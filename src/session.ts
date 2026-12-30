/**
 * Session management for Claude Telegram Bot.
 *
 * ClaudeSession class manages Claude Code sessions using the Agent SDK V1.
 * V1 supports full options (cwd, mcpServers, settingSources, etc.)
 */

import {
  query,
  type EffortLevel,
  type Options,
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { readFileSync, unlinkSync, writeFileSync } from "fs";
import type { Context } from "grammy";
import {
  ALLOWED_PATHS,
  CLAUDE_CLI_PATH,
  CLAUDE_MODEL,
  DISALLOWED_TOOLS,
  MCP_SERVERS,
  QUERY_TIMEOUT_MS,
  SAFETY_PROMPT,
  SESSION_FILE,
  STREAMING_THROTTLE_MS,
  TEMP_PATHS,
  THINKING_DEEP_KEYWORDS,
  THINKING_KEYWORDS,
  WORKING_DIR,
} from "./config";
import { formatToolStatus } from "./formatting";
import { checkPendingAskUserRequests } from "./handlers/streaming";
import { checkCommandSafety, isPathAllowed } from "./security";
import type {
  SavedSession,
  SessionHistory,
  StatusCallback,
  TokenUsage,
} from "./types";

/**
 * Determine reasoning effort based on message keywords.
 *
 * Since Sonnet 5 there is no fixed thinking budget any more: the model thinks
 * adaptively and decides for itself when and how much. What is still steered
 * from here is the depth, through the effort level.
 */
function getEffortLevel(message: string): EffortLevel {
  const msgLower = message.toLowerCase();

  // Check deep thinking triggers first (more specific)
  if (THINKING_DEEP_KEYWORDS.some((k) => msgLower.includes(k))) {
    return "xhigh";
  }

  // Check normal thinking triggers
  if (THINKING_KEYWORDS.some((k) => msgLower.includes(k))) {
    return "high";
  }

  // Default: short paths, the model decides on its own when to think
  return "low";
}

/**
 * Extract text content from SDK message.
 */
function getTextFromMessage(msg: SDKMessage): string | null {
  if (msg.type !== "assistant") return null;

  const textParts: string[] = [];
  for (const block of msg.message.content) {
    if (block.type === "text") {
      textParts.push(block.text);
    }
  }
  return textParts.length > 0 ? textParts.join("") : null;
}

/**
 * One message on its way through the bot, from the download to the answer.
 *
 * The signal is aborted by /stop, /new and a newer message, at any stage. Its
 * reason says which, see StopReason.
 */
export interface ProcessingRun {
  readonly signal: AbortSignal;
  /** Call when the message is done, whatever the outcome. */
  finish: () => void;
}

/** "interrupt": a newer message takes over, so the chat needs no notice. */
export type StopReason = "stop" | "interrupt";

/** Claude made no progress for the whole time limit. */
export class QueryTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`No progress for ${timeoutMs / 1000} s`);
    this.name = "QueryTimeoutError";
  }
}

/**
 * Whether an event shows that a request is moving. The CLI also reports a
 * running tool every few seconds (`tool_progress`), even if that tool hangs, so
 * only messages, tool results and thinking count.
 */
function isProgress(event: SDKMessage): boolean {
  return (
    event.type === "assistant" ||
    event.type === "user" ||
    (event.type === "system" && event.subtype === "thinking_tokens")
  );
}

/**
 * Manages Claude Code sessions using the Agent SDK V1.
 */
// Maximum number of sessions to keep in history
const MAX_SESSIONS = 5;

class ClaudeSession {
  sessionId: string | null = null;
  lastActivity: Date | null = null;
  queryStarted: Date | null = null;
  currentTool: string | null = null;
  lastTool: string | null = null;
  lastError: string | null = null;
  lastErrorTime: Date | null = null;
  lastUsage: TokenUsage | null = null;
  lastMessage: string | null = null;
  conversationTitle: string | null = null;

  /** How long a request may go without progress. Shorter in tests. */
  queryTimeoutMs = QUERY_TIMEOUT_MS;

  // Usually one. An album or a second chat of the same user can add more.
  private runs = new Set<AbortController>();
  private _userId: number | null = null;

  get isActive(): boolean {
    return this.sessionId !== null;
  }

  get isRunning(): boolean {
    return this.runs.size > 0;
  }

  /**
   * Mark a message as being processed, so that stop() reaches it from the
   * download on. Pass the signal to everything that takes time.
   */
  startProcessing(): ProcessingRun {
    const controller = new AbortController();
    this.runs.add(controller);
    return {
      signal: controller.signal,
      finish: () => {
        this.runs.delete(controller);
      },
    };
  }

  /**
   * Cancel everything that is being processed for this user. A message that
   * arrives afterwards starts a run of its own and is not affected.
   */
  stop(reason: StopReason = "stop"): void {
    for (const controller of this.runs) {
      controller.abort(reason);
    }
    this.runs.clear();
  }

  /**
   * Send a message to Claude with streaming updates via callback.
   *
   * @param signal - from startProcessing(), cancels the request
   * @param ctx - grammY context for ask_user button display
   */
  async sendMessageStreaming(
    message: string,
    username: string,
    userId: number,
    statusCallback: StatusCallback,
    signal: AbortSignal,
    chatId?: number,
    ctx?: Context
  ): Promise<string> {
    this._userId = userId;

    // Write chat context to file for ask_user MCP subprocess (SEC-004)
    const homeDir = process.env.HOME || "/tmp";
    const contextFile = `${homeDir}/.lydia-bibel-bot/ask-user/query-context.json`;
    await Bun.write(
      contextFile,
      JSON.stringify({ chat_id: chatId || "", user_id: userId })
    );

    const isNewSession = !this.isActive;
    const effort = getEffortLevel(message);
    const thinkingLabel = { low: "off", high: "normal", xhigh: "deep" }[
      effort as "low" | "high" | "xhigh"
    ];

    // Inject current date/time at session start so Claude doesn't need to call a tool for it
    let messageToSend = message;
    if (isNewSession) {
      const now = new Date();
      const datePrefix = `[Current date/time: ${now.toLocaleDateString(
        "en-US",
        {
          weekday: "long",
          year: "numeric",
          month: "long",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          timeZoneName: "short",
        }
      )}]\n\n`;
      messageToSend = datePrefix + message;
    }

    // Build SDK V1 options - supports all features
    const options: Options = {
      model: CLAUDE_MODEL,
      cwd: WORKING_DIR,
      settingSources: ["user", "project"],
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      systemPrompt: SAFETY_PROMPT,
      mcpServers: MCP_SERVERS,
      // Only the servers from MCP_SERVERS. Without this, settingSources "user"
      // also loads the MCP servers configured on the machine, and under
      // bypassPermissions any group member could make the agent call them.
      strictMcpConfig: true,
      // The Claude CLI attaches the account's claude.ai connectors (Gmail,
      // Drive, Calendar, ...) to every SDK session. Under bypassPermissions any
      // group member could make the agent call them. A true from any settings
      // source wins, so no settings.json can switch them back on.
      settings: { disableClaudeAiConnectors: true },
      // Pass the settings above over stdin. By default they appear in the
      // command line of the Claude process, which every user of the machine
      // can read with ps. Without this option the SDK also prints a
      // deprecation warning once per process as soon as
      // pathToClaudeCodeExecutable is set, as it is below for an installed
      // claude.
      settingsDelivery: "initialize",
      // Empty by default. The rationale, and when to fill it, is documented at
      // DISALLOWED_TOOLS in src/config.ts.
      disallowedTools: DISALLOWED_TOOLS,
      thinking: { type: "adaptive" },
      effort,
      additionalDirectories: ALLOWED_PATHS,
      resume: this.sessionId || undefined,
    };

    // Installed claude instead of the SDK's bundled binary (see config.ts)
    if (CLAUDE_CLI_PATH) {
      options.pathToClaudeCodeExecutable = CLAUDE_CLI_PATH;
    }

    if (this.sessionId && !isNewSession) {
      console.log(
        `RESUMING session ${this.sessionId.slice(
          0,
          8
        )}... (thinking=${thinkingLabel})`
      );
    } else {
      console.log(`STARTING new Claude session (thinking=${thinkingLabel})`);
      this.sessionId = null;
    }

    // Stopped during download or transcription
    if (signal.aborted) {
      console.log("Query cancelled before starting");
      throw new Error("Query cancelled");
    }

    // Ends the query: on stop(), or when it makes no progress
    const abortController = new AbortController();
    const abortQuery = () => abortController.abort();
    signal.addEventListener("abort", abortQuery, { once: true });
    let timedOut = false;
    const startTimer = () =>
      setTimeout(() => {
        timedOut = true;
        console.warn(`No progress for ${this.queryTimeoutMs} ms, aborting query`);
        abortQuery();
      }, this.queryTimeoutMs);
    let timer = startTimer();

    this.queryStarted = new Date();
    this.currentTool = null;

    // Response tracking
    const responseParts: string[] = [];
    let currentSegmentId = 0;
    let currentSegmentText = "";
    let lastTextUpdate = 0;
    let queryCompleted = false;
    let askUserTriggered = false;

    try {
      // Use V1 query() API - supports all options including cwd, mcpServers, etc.
      const queryInstance = query({
        prompt: messageToSend,
        options: {
          ...options,
          abortController,
        },
      });

      // Process streaming response
      for await (const event of queryInstance) {
        if (abortController.signal.aborted) break;

        if (isProgress(event)) {
          clearTimeout(timer);
          timer = startTimer();
        }

        // Capture session_id from first message
        if (!this.sessionId && event.session_id) {
          this.sessionId = event.session_id;
          console.log(`GOT session_id: ${this.sessionId!.slice(0, 8)}...`);
          this.saveSession();
        }

        // Handle different message types
        if (event.type === "assistant") {
          for (const block of event.message.content) {
            // Thinking blocks
            if (block.type === "thinking") {
              const thinkingText = block.thinking;
              if (thinkingText) {
                console.log(`THINKING BLOCK: ${thinkingText.slice(0, 100)}...`);
                await statusCallback("thinking", thinkingText);
              }
            }

            // Tool use blocks
            if (block.type === "tool_use") {
              const toolName = block.name;
              const toolInput = block.input as Record<string, unknown>;

              // Safety check for Bash commands
              if (toolName === "Bash") {
                const command = String(toolInput.command || "");
                const [isSafe, reason] = checkCommandSafety(command);
                if (!isSafe) {
                  console.warn(`BLOCKED: ${reason}`);
                  await statusCallback("tool", `BLOCKED: ${reason}`);
                  throw new Error(`Unsafe command blocked: ${reason}`);
                }
              }

              // Safety check for file operations
              if (["Read", "Write", "Edit"].includes(toolName)) {
                const filePath = String(toolInput.file_path || "");
                if (filePath) {
                  // Allow reads from temp paths and .claude directories
                  const isTmpRead =
                    toolName === "Read" &&
                    (TEMP_PATHS.some((p) => filePath.startsWith(p)) ||
                      filePath.includes("/.claude/"));

                  if (!isTmpRead && !isPathAllowed(filePath)) {
                    console.warn(
                      `BLOCKED: File access outside allowed paths: ${filePath}`
                    );
                    await statusCallback("tool", `Access denied: ${filePath}`);
                    throw new Error(`File access blocked: ${filePath}`);
                  }
                }
              }

              // Safety check for Glob and Grep path parameters
              if (["Glob", "Grep"].includes(toolName)) {
                const searchPath = String(toolInput.path || "");
                if (searchPath && !isPathAllowed(searchPath)) {
                  console.warn(
                    `BLOCKED: ${toolName} outside allowed paths: ${searchPath}`
                  );
                  await statusCallback("tool", `Access denied: ${searchPath}`);
                  throw new Error(`${toolName} access blocked: ${searchPath}`);
                }
              }

              // Segment ends when tool starts
              if (currentSegmentText) {
                await statusCallback(
                  "segment_end",
                  currentSegmentText,
                  currentSegmentId
                );
                currentSegmentId++;
                currentSegmentText = "";
              }

              // Format and show tool status
              const toolDisplay = formatToolStatus(toolName, toolInput);
              this.currentTool = toolDisplay;
              this.lastTool = toolDisplay;
              console.log(`Tool: ${toolDisplay}`);

              // Don't show tool status for ask_user - the buttons are self-explanatory
              if (!toolName.startsWith("mcp__ask-user")) {
                await statusCallback("tool", toolDisplay);
              }

              // Check for pending ask_user requests after ask-user MCP tool
              if (toolName.startsWith("mcp__ask-user") && ctx && chatId) {
                // Small delay to let MCP server write the file
                await new Promise((resolve) => setTimeout(resolve, 200));

                // Retry a few times in case of timing issues
                for (let attempt = 0; attempt < 3; attempt++) {
                  const buttonsSent = await checkPendingAskUserRequests(
                    ctx,
                    chatId
                  );
                  if (buttonsSent) {
                    askUserTriggered = true;
                    break;
                  }
                  if (attempt < 2) {
                    await new Promise((resolve) => setTimeout(resolve, 100));
                  }
                }
              }
            }

            // Text content
            if (block.type === "text") {
              responseParts.push(block.text);
              currentSegmentText += block.text;

              // Stream text updates (throttled)
              const now = Date.now();
              if (
                now - lastTextUpdate > STREAMING_THROTTLE_MS &&
                currentSegmentText.length > 20
              ) {
                await statusCallback(
                  "text",
                  currentSegmentText,
                  currentSegmentId
                );
                lastTextUpdate = now;
              }
            }
          }

          // Break out of event loop if ask_user was triggered
          if (askUserTriggered) {
            break;
          }
        }

        // Result message
        if (event.type === "result") {
          console.log("Response complete");
          queryCompleted = true;

          // Capture usage if available
          if ("usage" in event && event.usage) {
            this.lastUsage = event.usage as TokenUsage;
            const u = this.lastUsage;
            console.log(
              `Usage: in=${u.input_tokens} out=${u.output_tokens} cache_read=${
                u.cache_read_input_tokens || 0
              } cache_create=${u.cache_creation_input_tokens || 0}`
            );
          }
        }
      }

      // V1 query completes automatically when the generator ends
    } catch (error) {
      const errorStr = String(error).toLowerCase();
      const isCleanupError =
        errorStr.includes("cancel") || errorStr.includes("abort");

      if (
        isCleanupError &&
        (queryCompleted || askUserTriggered || abortController.signal.aborted)
      ) {
        console.warn(`Suppressed post-completion error: ${error}`);
      } else {
        console.error(`Error in query: ${error}`);
        this.lastError = String(error).slice(0, 100);
        this.lastErrorTime = new Date();
        throw error;
      }
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abortQuery);
      this.queryStarted = null;
      this.currentTool = null;
      // Clean up context file to prevent cross-session leaks (SEC-004)
      try {
        unlinkSync(contextFile);
      } catch {
        // File may already be deleted
      }
    }

    if (timedOut && !queryCompleted && !askUserTriggered) {
      const error = new QueryTimeoutError(this.queryTimeoutMs);
      this.lastError = error.message;
      this.lastErrorTime = new Date();
      throw error;
    }

    this.lastActivity = new Date();
    this.lastError = null;
    this.lastErrorTime = null;

    // If ask_user was triggered, return early - user will respond via button
    if (askUserTriggered) {
      await statusCallback("done", "");
      return "[Waiting for user selection]";
    }

    // Emit final segment
    if (currentSegmentText) {
      await statusCallback("segment_end", currentSegmentText, currentSegmentId);
    }

    await statusCallback("done", "");

    return responseParts.join("") || "No response from Claude.";
  }

  /**
   * Kill the current session (clear session_id).
   */
  async kill(): Promise<void> {
    this.sessionId = null;
    this._userId = null;
    this.lastActivity = null;
    this.conversationTitle = null;
    console.log("Session cleared");
  }

  /**
   * Save session to disk for resume after restart.
   * Saves to multi-session history format.
   */
  saveSession(): void {
    if (!this.sessionId || !this._userId) return;

    try {
      // Load existing session history
      const history = this.loadSessionHistory();

      // Create new session entry
      const newSession: SavedSession = {
        session_id: this.sessionId,
        user_id: this._userId,
        saved_at: new Date().toISOString(),
        working_dir: WORKING_DIR,
        title: this.conversationTitle || "Sitzung ohne Titel",
      };

      // Remove any existing entry with same session_id (update in place)
      const existingIndex = history.sessions.findIndex(
        (s) => s.session_id === this.sessionId
      );
      if (existingIndex !== -1) {
        history.sessions[existingIndex] = newSession;
      } else {
        // Add new session at the beginning
        history.sessions.unshift(newSession);
      }

      // Keep only the last MAX_SESSIONS
      history.sessions = history.sessions.slice(0, MAX_SESSIONS);

      // Save
      writeFileSync(SESSION_FILE, JSON.stringify(history, null, 2));
      console.log(`Session saved to ${SESSION_FILE}`);
    } catch (error) {
      console.warn(`Failed to save session: ${error}`);
    }
  }

  /**
   * Load session history from disk.
   */
  private loadSessionHistory(): SessionHistory {
    try {
      const file = Bun.file(SESSION_FILE);
      if (!file.size) {
        return { sessions: [] };
      }

      const text = readFileSync(SESSION_FILE, "utf-8");
      return JSON.parse(text) as SessionHistory;
    } catch {
      return { sessions: [] };
    }
  }

  /**
   * Get list of saved sessions for display.
   */
  getSessionList(userId: number): SavedSession[] {
    const history = this.loadSessionHistory();
    // Filter to only sessions for current working directory and user
    return history.sessions.filter(
      (s) =>
        s.user_id === userId &&
        (!s.working_dir || s.working_dir === WORKING_DIR)
    );
  }

  /**
   * Resume a specific session by ID.
   */
  resumeSession(
    sessionId: string,
    userId: number
  ): [success: boolean, message: string] {
    const history = this.loadSessionHistory();
    const sessionData = history.sessions.find((s) => s.session_id === sessionId);

    if (!sessionData) {
      return [false, "Sitzung nicht gefunden"];
    }

    if (sessionData.user_id !== userId) {
      return [false, "Sitzung nicht gefunden"];
    }

    if (sessionData.working_dir && sessionData.working_dir !== WORKING_DIR) {
      return [false, "Sitzung gehoert zu einem anderen Arbeitsverzeichnis"];
    }

    this.sessionId = sessionData.session_id;
    this.conversationTitle = sessionData.title;
    this.lastActivity = new Date();

    console.log(
      `Resumed session ${sessionData.session_id.slice(0, 8)}... - "${sessionData.title}"`
    );

    return [
      true,
      `Sitzung fortgesetzt: "${sessionData.title}"`,
    ];
  }

  /**
   * Resume the last persisted session (legacy method, now resumes most recent).
   */
  resumeLast(userId: number): [success: boolean, message: string] {
    const sessions = this.getSessionList(userId);
    if (sessions.length === 0) {
      return [false, "Keine gespeicherten Sitzungen"];
    }

    return this.resumeSession(sessions[0]!.session_id, userId);
  }
}

// Per-user session instances (H2: multi-user isolation)
const sessions = new Map<number, ClaudeSession>();

/**
 * Get or create a session for a specific user.
 */
export function getSession(userId: number): ClaudeSession {
  let userSession = sessions.get(userId);
  if (!userSession) {
    userSession = new ClaudeSession();
    sessions.set(userId, userSession);
  }
  return userSession;
}
