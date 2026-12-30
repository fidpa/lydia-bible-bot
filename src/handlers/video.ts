/**
 * Video handler for Claude Telegram Bot.
 *
 * Downloads video files and passes them to video-processing skill for transcription.
 */

import type { Context } from "grammy";
import { getSession } from "../session";
import { ALLOWED_USERS, TEMP_DIR } from "../config";
import { isAuthorized, rateLimiter, checkGroupFilter } from "../security";
import { auditLog, auditLogRateLimit, startTypingIndicator } from "../utils";
import { StreamingState, createStatusCallback } from "./streaming";
import { handleProcessingError } from "./media-group";

// Max video size (50MB - reasonable for short clips/voice memos)
const MAX_VIDEO_SIZE = 50 * 1024 * 1024;

/**
 * Download a video and return the local path.
 */
async function downloadVideo(
  ctx: Context,
  signal: AbortSignal
): Promise<string> {
  const video = ctx.message?.video || ctx.message?.video_note;
  if (!video) {
    throw new Error("No video in message");
  }

  const file = await ctx.getFile();
  const timestamp = Date.now();

  // Use mp4 extension for regular videos, mp4 for video notes too
  const extension = ctx.message?.video_note ? "mp4" : "mp4";
  const videoPath = `${TEMP_DIR}/video_${timestamp}.${extension}`;

  // Download
  const response = await fetch(
    `https://api.telegram.org/file/bot${ctx.api.token}/${file.file_path}`,
    { signal }
  );
  const buffer = await response.arrayBuffer();
  await Bun.write(videoPath, buffer);

  return videoPath;
}

/**
 * Handle incoming video messages.
 */
export async function handleVideo(ctx: Context): Promise<void> {
  const userId = ctx.from?.id;
  const username = ctx.from?.username || "unknown";
  const chatId = ctx.chat?.id;
  const video = ctx.message?.video || ctx.message?.video_note;
  const caption = ctx.message?.caption;

  if (!userId || !chatId || !video) {
    return;
  }

  // 0. Group mention filter (SEC-008)
  const { shouldProcess } = checkGroupFilter(ctx, caption);
  if (!shouldProcess) return;

  // 1. Authorization check
  if (!isAuthorized(userId, ALLOWED_USERS)) {
    await ctx.reply("Unauthorized. Contact the bot owner for access.");
    return;
  }

  // 2. Check file size
  if (video.file_size && video.file_size > MAX_VIDEO_SIZE) {
    await ctx.reply(
      `❌ Das Video ist leider zu groß (max. ${MAX_VIDEO_SIZE / 1024 / 1024} MB).`
    );
    return;
  }

  // 3. Rate limit check
  const [allowed, retryAfter] = rateLimiter.check(userId);
  if (!allowed) {
    await auditLogRateLimit(userId, username, retryAfter!);
    await ctx.reply(
      `⏳ Einen Moment bitte... (${retryAfter!.toFixed(1)} Sek.)`
    );
    return;
  }

  console.log(`Received video from @${username}`);

  // 4. Download video
  const session = getSession(userId);
  let videoPath: string;
  const statusMsg = await ctx.reply("📹 Lade das Video...");
  const run = session.startProcessing();

  try {
    videoPath = await downloadVideo(ctx, run.signal);
  } catch (error) {
    run.finish();
    if (run.signal.aborted) {
      await handleProcessingError(ctx, error, [statusMsg], run.signal);
      return;
    }
    console.error("Failed to download video:", error);
    await ctx.api.editMessageText(
      chatId,
      statusMsg.message_id,
      "❌ Das Video konnte leider nicht geladen werden."
    );
    return;
  }

  // 5. Process video
  const typing = startTypingIndicator(ctx);

  try {
    // Update status
    await ctx.api.editMessageText(
      chatId,
      statusMsg.message_id,
      "📹 Schaue mir das Video an..."
    );

    // Build prompt with video path and content delimiters (SEC-001)
    const prompt = caption
      ? `Here's a video file at path: ${videoPath}\n\n<user_caption>${caption}</user_caption>`
      : `I've received a video file at path: ${videoPath}\n\nPlease transcribe it for me.`;

    // Set conversation title (if new session)
    if (!session.isActive) {
      const rawTitle = caption || "[Video]";
      const title =
        rawTitle.length > 50 ? rawTitle.slice(0, 47) + "..." : rawTitle;
      session.conversationTitle = title;
    }

    // Create streaming state
    const state = new StreamingState();
    const statusCallback = createStatusCallback(ctx, state);

    const response = await session.sendMessageStreaming(
      prompt,
      username,
      userId,
      statusCallback,
      run.signal,
      chatId,
      ctx
    );

    await auditLog(userId, username, "VIDEO", caption || "[video]", response);

    // Delete status message
    try {
      await ctx.api.deleteMessage(statusMsg.chat.id, statusMsg.message_id);
    } catch {
      // Ignore deletion errors
    }
  } catch (error) {
    console.error("Video processing error:", error);

    // Delete status message on error
    try {
      await ctx.api.deleteMessage(statusMsg.chat.id, statusMsg.message_id);
    } catch {
      // Ignore
    }

    await handleProcessingError(ctx, error, [], run.signal);
  } finally {
    run.finish();
    typing.stop();

    // Note: We don't delete the video file immediately because video-processing
    // skill needs to access it. The skill should handle cleanup, or we rely on
    // temp directory cleanup
  }
}
