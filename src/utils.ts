/**
 * Utility functions for Claude Telegram Bot.
 *
 * Audit logging, voice transcription, typing indicator.
 */

import type { Chat } from "grammy/types";
import type { Context } from "grammy";
import type { AuditEvent } from "./types";
import { unlinkSync, statSync, rmSync } from "fs";
import { inspect } from "util";
import {
  AUDIT_LOG_PATH,
  AUDIT_LOG_JSON,
  TRANSCRIPTION_AVAILABLE,
  TELEGRAM_TOKEN,
  TEMP_DIR,
  WHISPER_CLI_PATH,
  WHISPER_MODEL_PATH,
} from "./config";

// ============== Secret Redaction ==============

// Telegram bot token shape (bot id, colon, 35-character secret). Catches
// tokens that are not the configured one, e.g. after a token rotation.
const BOT_TOKEN_PATTERN = /\d{8,10}:[A-Za-z0-9_-]{35}/g;

/**
 * Redact known secrets from a string before logging.
 */
export function redactSecrets(text: string): string {
  let redacted = text;
  // Redact Telegram bot token
  if (TELEGRAM_TOKEN) {
    redacted = redacted.replaceAll(TELEGRAM_TOKEN, "[REDACTED]");
  }
  // Redact Anthropic API key pattern
  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  if (anthropicKey) {
    redacted = redacted.replaceAll(anthropicKey, "[REDACTED]");
  }
  return redacted.replace(BOT_TOKEN_PATTERN, "[REDACTED]");
}

// ============== Console Redaction ==============

/**
 * Libraries log on their own, past bot.catch and the audit log. The grammY
 * runner prints failed getUpdates calls with console.error, and the nested
 * fetch error carries the request URL including the bot token in its `path`
 * property. Objects are therefore formatted to a string first (nested
 * properties included) and redacted afterwards.
 */
function redactLogArg(arg: unknown): unknown {
  if (typeof arg === "string") return redactSecrets(arg);
  if (arg === null || (typeof arg !== "object" && typeof arg !== "function")) {
    return arg;
  }
  return redactSecrets(inspect(arg, { depth: 5 }));
}

for (const level of ["log", "info", "warn", "error", "debug"] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => original(...args.map(redactLogArg));
}

/**
 * Bun prints uncaught errors itself, past the console wrapper above, including
 * the nested fetch error and its `path` with the bot token. This happens when
 * bot.api.getMe() fails at startup (top-level await in index.ts, e.g. Telegram
 * unreachable). Route them through console.error and keep Bun's exit code 1,
 * so a supervisor with a restart policy restarts the bot as before.
 */
process.on("uncaughtException", (err) => {
  console.error("Uncaught exception:", err);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled rejection:", reason);
  process.exit(1);
});

// ============== Audit Logging ==============

async function writeAuditLog(event: AuditEvent): Promise<void> {
  try {
    let content: string;
    if (AUDIT_LOG_JSON) {
      content = redactSecrets(JSON.stringify(event)) + "\n";
    } else {
      // Plain text format for readability
      const lines = ["\n" + "=".repeat(60)];
      for (const [key, value] of Object.entries(event)) {
        let displayValue = value;
        if (
          (key === "content" || key === "response") &&
          String(value).length > 500
        ) {
          displayValue = String(value).slice(0, 500) + "...";
        }
        lines.push(`${key}: ${displayValue}`);
      }
      content = redactSecrets(lines.join("\n") + "\n");
    }

    // Append to audit log file
    const fs = await import("fs/promises");
    await fs.appendFile(AUDIT_LOG_PATH, content, { mode: 0o600 });
  } catch (error) {
    console.error("Failed to write audit log:", error);
  }
}

export async function auditLog(
  userId: number,
  username: string,
  messageType: string,
  content: string,
  response = ""
): Promise<void> {
  const event: AuditEvent = {
    timestamp: new Date().toISOString(),
    event: "message",
    user_id: userId,
    username,
    message_type: messageType,
    content,
  };
  if (response) {
    event.response = response;
  }
  await writeAuditLog(event);
}

export async function auditLogAuth(
  userId: number,
  username: string,
  authorized: boolean
): Promise<void> {
  await writeAuditLog({
    timestamp: new Date().toISOString(),
    event: "auth",
    user_id: userId,
    username,
    authorized,
  });
}

export async function auditLogTool(
  userId: number,
  username: string,
  toolName: string,
  toolInput: Record<string, unknown>,
  blocked = false,
  reason = ""
): Promise<void> {
  const event: AuditEvent = {
    timestamp: new Date().toISOString(),
    event: "tool_use",
    user_id: userId,
    username,
    tool_name: toolName,
    tool_input: toolInput,
    blocked,
  };
  if (blocked && reason) {
    event.reason = reason;
  }
  await writeAuditLog(event);
}

export async function auditLogError(
  userId: number,
  username: string,
  error: string,
  context = ""
): Promise<void> {
  const event: AuditEvent = {
    timestamp: new Date().toISOString(),
    event: "error",
    user_id: userId,
    username,
    error,
  };
  if (context) {
    event.context = context;
  }
  await writeAuditLog(event);
}

export async function auditLogRateLimit(
  userId: number,
  username: string,
  retryAfter: number
): Promise<void> {
  await writeAuditLog({
    timestamp: new Date().toISOString(),
    event: "rate_limit",
    user_id: userId,
    username,
    retry_after: retryAfter,
  });
}

// ============== Voice Transcription ==============

const WHISPER_TIMEOUT_MS = 120_000;

/**
 * Convert audio to 16kHz mono WAV for whisper-cli compatibility.
 * whisper-cli cannot decode OGG/Opus (Telegram voice format) directly.
 */
async function convertToWav(
  inputPath: string,
  signal: AbortSignal
): Promise<string | null> {
  const hasExtension = /\.[^.]+$/.test(inputPath);
  const wavPath = hasExtension
    ? inputPath.replace(/\.[^.]+$/, ".wav")
    : `${inputPath}.wav`;
  try {
    const proc = Bun.spawn(
      ["ffmpeg", "-loglevel", "error", "-i", inputPath, "-ar", "16000", "-ac", "1", "-y", wavPath],
      { stdout: "pipe", stderr: "pipe", signal }
    );
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      const stderr = await new Response(proc.stderr).text();
      console.error(`ffmpeg exited with code ${exitCode}:`, stderr.trim());
      return null;
    }
    return wavPath;
  } catch (error) {
    console.error("ffmpeg conversion failed:", error);
    return null;
  }
}

/**
 * Transcribe audio locally using whisper-cli (whisper.cpp).
 * German-tuned GGML model. Converts non-WAV to WAV first via ffmpeg.
 */
async function transcribeLocal(
  filePath: string,
  signal: AbortSignal
): Promise<string | null> {
  let wavPath: string | null = null;

  try {
    // Convert to WAV if not already WAV
    const inputPath = filePath.endsWith(".wav") ? filePath : await convertToWav(filePath, signal);
    if (!inputPath) {
      console.error("Failed to convert audio to WAV");
      return null;
    }
    if (inputPath !== filePath) {
      wavPath = inputPath;
    }

    const proc = Bun.spawn(
      [
        WHISPER_CLI_PATH,
        "--model", WHISPER_MODEL_PATH,
        "--language", "de",
        "--no-timestamps",
        "--no-prints",
        inputPath,
      ],
      {
        stdout: "pipe",
        stderr: "pipe",
        signal,
      }
    );

    let timeoutId: Timer | undefined;
    const result = await Promise.race([
      (async () => {
        const [stdout, stderr] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
        ]);
        const exitCode = await proc.exited;
        clearTimeout(timeoutId);
        return { stdout, stderr, exitCode, timedOut: false };
      })(),
      new Promise<{ stdout: string; stderr: string; exitCode: number; timedOut: boolean }>(
        (resolve) => {
          timeoutId = setTimeout(() => {
            proc.kill();
            resolve({ stdout: "", stderr: "", exitCode: -1, timedOut: true });
          }, WHISPER_TIMEOUT_MS);
        }
      ),
    ]);

    if (result.timedOut) {
      console.error(`whisper-cli timed out after ${WHISPER_TIMEOUT_MS}ms`);
      return null;
    }

    // whisper-cli returns exit 0 even on read errors — check stderr
    if (result.exitCode !== 0 || result.stderr.includes("failed to read")) {
      console.error("whisper-cli failed:", result.stderr.trim());
      return null;
    }

    const text = result.stdout.trim();
    return text || null;
  } catch (error) {
    console.error("Local transcription failed:", error);
    return null;
  } finally {
    // Clean up temporary WAV
    if (wavPath) {
      try { unlinkSync(wavPath); } catch { /* ignore */ }
    }
  }
}

/**
 * Transcribe audio file using local whisper-cli.
 * Returns transcript text or null on failure/disabled. An aborted signal ends
 * the programs, the caller has to check it before it reports a failure.
 */
export async function transcribeVoice(
  filePath: string,
  signal: AbortSignal
): Promise<string | null> {
  if (!TRANSCRIPTION_AVAILABLE) {
    return null;
  }

  return transcribeLocal(filePath, signal);
}

// ============== Typing Indicator ==============

export interface TypingController {
  stop: () => void;
}

export function startTypingIndicator(ctx: Context): TypingController {
  let running = true;

  const loop = async () => {
    while (running) {
      try {
        await ctx.replyWithChatAction("typing");
      } catch (error) {
        console.debug("Typing indicator failed:", error);
      }
      await Bun.sleep(4000);
    }
  };

  // Start the loop
  loop();

  return {
    stop: () => {
      running = false;
    },
  };
}

// ============== Message Interrupt ==============

// Import session lazily to avoid circular dependency
let sessionModule: {
  getSession: (userId: number) => {
    isRunning: boolean;
    stop: (reason: "interrupt") => void;
  };
} | null = null;

export async function checkInterrupt(text: string, userId: number): Promise<string> {
  if (!text || !text.startsWith("!")) {
    return text;
  }

  // Lazy import to avoid circular dependency
  if (!sessionModule) {
    sessionModule = await import("./session");
  }

  const strippedText = text.slice(1).trimStart();
  const session = sessionModule.getSession(userId);

  if (session.isRunning) {
    console.log("! prefix - interrupting current query");
    session.stop("interrupt");
    // Let the old query wind down, both resume the same Claude session
    await Bun.sleep(100);
  }

  return strippedText;
}

// ============== Temp File Cleanup ==============

/**
 * Clean up temp files older than maxAgeMs (default: 30 minutes).
 */
export function cleanupTempFiles(maxAgeMs = 30 * 60 * 1000): void {
  try {
    const now = Date.now();

    // Clean individual files
    for (const entry of new Bun.Glob("*").scanSync({ cwd: TEMP_DIR, dot: false })) {
      if (entry === ".keep") continue;
      const filePath = `${TEMP_DIR}/${entry}`;
      try {
        const file = Bun.file(filePath);
        if (now - file.lastModified > maxAgeMs) {
          unlinkSync(filePath);
        }
      } catch {
        // Skip files that can't be stat'd or deleted
      }
    }

    // Clean archive_* directories
    for (const entry of new Bun.Glob("archive_*").scanSync({ cwd: TEMP_DIR, dot: false })) {
      const dirPath = `${TEMP_DIR}/${entry}`;
      try {
        const stat = statSync(dirPath);
        if (now - stat.mtimeMs > maxAgeMs) {
          rmSync(dirPath, { recursive: true });
        }
      } catch {
        // Skip directories that can't be stat'd or deleted
      }
    }
  } catch (error) {
    console.error("Temp cleanup failed:", error);
  }
}

// Run cleanup every 10 minutes
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;
setInterval(() => cleanupTempFiles(), CLEANUP_INTERVAL_MS);
// Initial cleanup on startup
cleanupTempFiles();
