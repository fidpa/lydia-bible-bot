/**
 * Text message handler for Claude Telegram Bot.
 */

import type { Context } from "grammy";
import { getSession } from "../session";
import { ALLOWED_USERS } from "../config";
import {
  isAuthorized,
  rateLimiter,
  MAX_MESSAGE_LENGTH,
  checkGroupFilter,
} from "../security";
import {
  auditLog,
  auditLogRateLimit,
  checkInterrupt,
  startTypingIndicator,
} from "../utils";
import { handleProcessingError } from "./media-group";
import { StreamingState, createStatusCallback } from "./streaming";

/**
 * Handle incoming text messages.
 */
export async function handleText(ctx: Context): Promise<void> {
  const userId = ctx.from?.id;
  const username = ctx.from?.username || "unknown";
  const chatId = ctx.chat?.id;
  let message = ctx.message?.text;

  if (!userId || !message || !chatId) {
    return;
  }

  // 0. Group mention filter: only respond to @mentions or replies to bot (SEC-008)
  const { shouldProcess, cleanedText } = checkGroupFilter(ctx, message);
  if (!shouldProcess) return;
  message = cleanedText || message;
  if (!message) return;

  // 1. Authorization check
  if (!isAuthorized(userId, ALLOWED_USERS)) {
    await ctx.reply("Unauthorized. Contact the bot owner for access.");
    return;
  }

  // 2. Input length validation (L3)
  if (message.length > MAX_MESSAGE_LENGTH) {
    message = message.slice(0, MAX_MESSAGE_LENGTH);
  }

  // 3. Check for interrupt prefix
  message = await checkInterrupt(message, userId);
  if (!message.trim()) {
    return;
  }

  await processText(ctx, message, userId, username, chatId);
}

/**
 * Send a text to Claude and stream the answer into the chat. Used for incoming
 * messages and for /retry, which has only the stored text and no message.
 */
export async function processText(
  ctx: Context,
  message: string,
  userId: number,
  username: string,
  chatId: number
): Promise<void> {
  const session = getSession(userId);

  // 3. Rate limit check
  const [allowed, retryAfter] = rateLimiter.check(userId);
  if (!allowed) {
    await auditLogRateLimit(userId, username, retryAfter!);
    await ctx.reply(
      `⏳ Einen Moment bitte... (${retryAfter!.toFixed(1)} Sek.)`
    );
    return;
  }

  // 4. Store message for retry
  session.lastMessage = message;

  // 5. Set conversation title from first message (if new session)
  if (!session.isActive) {
    // Truncate title to ~50 chars
    const title =
      message.length > 50 ? message.slice(0, 47) + "..." : message;
    session.conversationTitle = title;
  }

  // 6. Mark processing started
  const run = session.startProcessing();

  // 7. Start typing indicator
  const typing = startTypingIndicator(ctx);

  // 8. Create streaming state and callback
  let state = new StreamingState();
  let statusCallback = createStatusCallback(ctx, state);

  // 9. Send to Claude with retry logic for crashes
  const MAX_RETRIES = 1;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await session.sendMessageStreaming(
        message,
        username,
        userId,
        statusCallback,
        run.signal,
        chatId,
        ctx
      );

      // 10. Audit log
      await auditLog(userId, username, "TEXT", message, response);
      break; // Success - exit retry loop
    } catch (error) {
      const errorStr = String(error);
      const isClaudeCodeCrash = errorStr.includes("exited with code");

      // Retry on Claude Code crash (not user cancellation)
      if (isClaudeCodeCrash && attempt < MAX_RETRIES && !run.signal.aborted) {
        // Clean up any partial messages from this attempt
        for (const toolMsg of state.toolMessages) {
          try {
            await ctx.api.deleteMessage(toolMsg.chat.id, toolMsg.message_id);
          } catch {
            // Ignore cleanup errors
          }
        }

        console.log(
          `Claude Code crashed, retrying (attempt ${attempt + 2}/${MAX_RETRIES + 1})...`
        );
        await session.kill(); // Clear corrupted session
        await ctx.reply("⚠️ Entschuldigung, ich muss kurz neu ansetzen...");
        // Reset state for retry
        state = new StreamingState();
        statusCallback = createStatusCallback(ctx, state);
        continue;
      }

      // Final attempt failed or non-retryable error
      await handleProcessingError(ctx, error, state.toolMessages, run.signal);
      break; // Exit loop after handling error
    }
  }

  // 11. Cleanup
  run.finish();
  typing.stop();
}
