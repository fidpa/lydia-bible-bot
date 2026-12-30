/**
 * A chat with the bot's own handlers behind the real grammY Bot, so that they
 * get a real Context. Only the calls to Telegram's servers are answered here.
 */

import { Bot } from "grammy";
import type { Message, Update } from "grammy/types";
import {
  handleAudio,
  handleDocument,
  handleNew,
  handlePhoto,
  handleRetry,
  handleStop,
  handleText,
  handleVideo,
  handleVoice,
} from "../../src/handlers";

const ME = {
  id: 999,
  is_bot: true as const,
  first_name: "Lydia",
  username: "lydia_test_bot",
  can_join_groups: true,
  can_read_all_group_messages: false,
  can_manage_bots: false,
  supports_inline_queries: false,
  supports_join_request_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  supports_guest_queries: false,
  needs_inline_query_location: false,
  has_topic_sidebar: false,
};

export interface FakeChat {
  /** Hands a message to the bot and resolves once it is handled. */
  send: (message: string | Partial<Message>) => Promise<void>;
  /** Every text the bot sent or edited, oldest first. */
  sent: string[];
  /** The messages of the bot that are in the chat right now, oldest first. */
  visible: () => string[];
  /** Texts that Telegram would not accept. */
  rejected: string[];
}

let nextId = 1;

export function fakeChat(
  userId: number,
  options: { group?: boolean; rejectHtml?: boolean } = {}
): FakeChat {
  const sent: string[] = [];
  const rejected: string[] = [];
  const messages = new Map<number, string>();
  const chat = options.group
    ? { id: -1000 - userId, type: "group" as const, title: "Test" }
    : { id: userId, type: "private" as const, first_name: "Test" };

  const bot = new Bot("test-token-not-real", { botInfo: ME });
  bot.api.config.use(async (_prev, method, payload) => {
    const { text, parse_mode, message_id = nextId++ } = payload as {
      text?: string;
      parse_mode?: string;
      message_id?: number;
    };
    if (text !== undefined) {
      const refused =
        !text.trim() || text.length > 4096 || (options.rejectHtml && parse_mode === "HTML");
      if (refused) {
        rejected.push(text);
        return { ok: false, error_code: 400, description: "Bad Request" } as never;
      }
      sent.push(text);
      messages.set(message_id, text);
    }
    if (method === "deleteMessage") messages.delete(message_id);
    const result =
      method === "getFile"
        ? { file_id: "f", file_unique_id: "f", file_path: "voice/file" }
        : { message_id, date: 0, chat, text };
    return { ok: true, result } as never;
  });

  // The registrations of src/index.ts that the tests need. index.ts itself
  // starts polling on import.
  bot.command("new", handleNew);
  bot.command("stop", handleStop);
  bot.command("retry", handleRetry);
  bot.on("message:text", handleText);
  bot.on("message:voice", handleVoice);
  bot.on("message:photo", handlePhoto);
  bot.on("message:document", handleDocument);
  bot.on("message:audio", handleAudio);
  bot.on("message:video", handleVideo);

  return {
    sent,
    rejected,
    visible: () => [...messages.values()],
    send: async (message) => {
      const content =
        typeof message !== "string"
          ? message
          : {
              text: message,
              entities: message.startsWith("/")
                ? [{ type: "bot_command", offset: 0, length: message.length }]
                : [],
            };
      await bot.handleUpdate({
        update_id: nextId++,
        message: {
          message_id: nextId++,
          date: 0,
          chat,
          from: { id: userId, is_bot: false, first_name: "Test", username: "tester" },
          ...content,
        },
      } as Update);
    },
  };
}
