/**
 * Audio handler for Claude Telegram Bot.
 *
 * Handles native Telegram audio messages and audio files sent as documents.
 * Transcribes using local whisper-cli, then processes with Claude.
 */

import type { Context } from "grammy";
import { unlinkSync } from "fs";
import { getSession } from "../session";
import { ALLOWED_USERS, TEMP_DIR, TRANSCRIPTION_AVAILABLE } from "../config";
import {
  isAuthorized,
  rateLimiter,
  checkGroupFilter,
  consumePendingVoiceTrigger,
} from "../security";
import {
  auditLog,
  auditLogRateLimit,
  transcribeVoice,
  startTypingIndicator,
} from "../utils";
import { handleProcessingError } from "./media-group";
import { StreamingState, createStatusCallback } from "./streaming";

// Supported audio file extensions
const AUDIO_EXTENSIONS = [
  ".mp3",
  ".m4a",
  ".ogg",
  ".wav",
  ".aac",
  ".flac",
  ".opus",
  ".wma",
];

/**
 * Check if a file is an audio file by extension or mime type.
 */
export function isAudioFile(fileName?: string, mimeType?: string): boolean {
  if (mimeType?.startsWith("audio/")) {
    return true;
  }
  if (fileName) {
    const ext = "." + (fileName.split(".").pop() || "").toLowerCase();
    return AUDIO_EXTENSIONS.includes(ext);
  }
  return false;
}

/**
 * Process an audio file: transcribe and send to Claude.
 * The caller owns the run behind the signal and finishes it.
 */
export async function processAudioFile(
  ctx: Context,
  filePath: string,
  caption: string | undefined,
  userId: number,
  username: string,
  chatId: number,
  signal: AbortSignal
): Promise<void> {
  if (!TRANSCRIPTION_AVAILABLE) {
    await ctx.reply(
      "Voice transcription is not configured. Set WHISPER_MODE in .env"
    );
    return;
  }

  const session = getSession(userId);
  const typing = startTypingIndicator(ctx);

  try {
    // Transcribe
    const statusMsg = await ctx.reply("🎤 Höre zu...");

    const transcript = await transcribeVoice(filePath, signal);
    signal.throwIfAborted();
    if (!transcript) {
      await ctx.api.editMessageText(
        chatId,
        statusMsg.message_id,
        "❌ Ich konnte die Aufnahme leider nicht verstehen."
      );
      return;
    }

    // Show transcript
    const maxDisplay = 4000;
    const displayTranscript =
      transcript.length > maxDisplay
        ? transcript.slice(0, maxDisplay) + "…"
        : transcript;
    await ctx.api.editMessageText(
      chatId,
      statusMsg.message_id,
      `🎤 "${displayTranscript}"`
    );

    // Build prompt: transcript + optional caption (SEC-001)
    const prompt = caption
      ? `${transcript}\n\n<user_caption>${caption}</user_caption>`
      : transcript;

    // Set conversation title (if new session)
    if (!session.isActive) {
      const title =
        transcript.length > 50
          ? transcript.slice(0, 47) + "..."
          : transcript;
      session.conversationTitle = title;
    }

    // Create streaming state and callback
    const state = new StreamingState();
    const statusCallback = createStatusCallback(ctx, state);

    // Send to Claude
    const claudeResponse = await session.sendMessageStreaming(
      prompt,
      username,
      userId,
      statusCallback,
      signal,
      chatId,
      ctx
    );

    // Audit log
    await auditLog(userId, username, "AUDIO", transcript, claudeResponse);
  } catch (error) {
    await handleProcessingError(ctx, error, [], signal);
  } finally {
    typing.stop();

    // Clean up audio file
    try {
      unlinkSync(filePath);
    } catch (error) {
      console.debug("Failed to delete audio file:", error);
    }
  }
}

/**
 * Handle incoming native Telegram audio messages.
 */
export async function handleAudio(ctx: Context): Promise<void> {
  const userId = ctx.from?.id;
  const username = ctx.from?.username || "unknown";
  const chatId = ctx.chat?.id;
  const audio = ctx.message?.audio;

  if (!userId || !chatId || !audio) {
    return;
  }

  // 0. Group filter: check /voice trigger first, then fall back to mention/reply (SEC-008)
  const voiceTriggered = consumePendingVoiceTrigger(userId, chatId);
  if (!voiceTriggered) {
    const { shouldProcess } = checkGroupFilter(ctx, ctx.message?.caption);
    if (!shouldProcess) return;
  }

  // 1. Authorization check
  if (!isAuthorized(userId, ALLOWED_USERS)) {
    await ctx.reply("Unauthorized. Contact the bot owner for access.");
    return;
  }

  // 2. Rate limit check
  const [allowed, retryAfter] = rateLimiter.check(userId);
  if (!allowed) {
    await auditLogRateLimit(userId, username, retryAfter!);
    await ctx.reply(
      `⏳ Einen Moment bitte... (${retryAfter!.toFixed(1)} Sek.)`
    );
    return;
  }

  console.log(`Received audio from @${username}`);

  const run = getSession(userId).startProcessing();
  try {
    // 3. Download audio file
    let audioPath: string;
    try {
      const file = await ctx.getFile();
      const timestamp = Date.now();
      const rawExt = audio.file_name?.split(".").pop() || "mp3";
      const ext = rawExt.replace(/[^a-zA-Z0-9]/g, "").slice(0, 10) || "mp3";
      const random = crypto.randomUUID().slice(0, 8);
      audioPath = `${TEMP_DIR}/audio_${timestamp}_${random}.${ext}`;

      const response = await fetch(
        `https://api.telegram.org/file/bot${ctx.api.token}/${file.file_path}`,
        { signal: run.signal }
      );
      const buffer = await response.arrayBuffer();
      await Bun.write(audioPath, buffer);
    } catch (error) {
      if (run.signal.aborted) {
        await handleProcessingError(ctx, error, [], run.signal);
        return;
      }
      console.error("Failed to download audio:", error);
      await ctx.reply("❌ Die Audiodatei konnte leider nicht geladen werden.");
      return;
    }

    // 4. Process audio
    await processAudioFile(
      ctx,
      audioPath,
      ctx.message?.caption,
      userId,
      username,
      chatId,
      run.signal
    );
  } finally {
    run.finish();
  }
}
