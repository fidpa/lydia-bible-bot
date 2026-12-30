/**
 * How a request to Claude is repeated, cancelled and timed out.
 *
 * Every test has a user of its own, because session and rate limit live per
 * user for as long as the process runs.
 */

import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "fs";
import { join } from "path";
import type { Message } from "grammy/types";
import { QUERY_TIMEOUT_MS } from "../src/config";
import { getSession } from "../src/session";
import { fakeChat } from "./helpers/telegram";

const HOME = process.env.HOME!;
const ANSWER = "Hier ist meine Antwort."; // from helpers/claude-cli.ts
const PROMPTS = join(HOME, "prompts.log");
const WHISPER_STARTED = join(HOME, "whisper-started");
const WHISPER_FINISHED = join(HOME, "whisper-finished");

const realFetch = globalThis.fetch;
let nextUser = 1;
let user: number;

beforeEach(() => {
  user = nextUser++;
  rmSync(PROMPTS, { force: true });
  rmSync(WHISPER_STARTED, { force: true });
  rmSync(WHISPER_FINISHED, { force: true });
  stubDownload(async () => new Response("content"));
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Replaces the file download, the only fetch() in the handlers. */
function stubDownload(download: (signal?: AbortSignal | null) => Promise<Response>): void {
  globalThis.fetch = Object.assign(
    (_url: unknown, init?: RequestInit) => download(init?.signal),
    { preconnect: realFetch.preconnect }
  );
}

/** A download that takes a second, or less if it is aborted. */
function slowDownload(): { started: number; finished: number } {
  const state = { started: 0, finished: 0 };
  stubDownload(async (signal) => {
    state.started++;
    for (let i = 0; i < 100; i++) {
      signal?.throwIfAborted();
      await Bun.sleep(10);
    }
    state.finished++;
    return new Response("content");
  });
  return state;
}

/** The prompts that reached Claude, in order. */
function prompts(): string[] {
  if (!existsSync(PROMPTS)) return [];
  return readFileSync(PROMPTS, "utf-8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Condition not met within 5 s");
    await Bun.sleep(10);
  }
}

const file = { file_id: "f", file_unique_id: "f" };
const VOICE = { voice: { ...file, duration: 1 } } satisfies Partial<Message>;

const DOWNLOADS: Record<string, Partial<Message>> = {
  voice: VOICE,
  audio: { audio: { ...file, duration: 1 } },
  photo: { photo: [{ ...file, width: 1, height: 1 }] },
  album: { photo: [{ ...file, width: 1, height: 1 }], media_group_id: "album" },
  video: { video: { ...file, duration: 1, width: 1, height: 1 } },
  document: { document: { ...file, file_name: "a.txt" } },
  "audio document": { document: { ...file, file_name: "a.mp3" } },
};

// ============== /retry ==============

for (const group of [false, true]) {
  test(`/retry sends the last message again (${group ? "group" : "private chat"})`, async () => {
    const chat = fakeChat(user, { group });
    await chat.send("@lydia_test_bot Was ist Gnade?");
    await chat.send("/retry");

    expect(prompts()).toHaveLength(2);
    expect(prompts()[1]).toContain("Was ist Gnade?");
    expect(chat.sent.filter((text) => text.includes(ANSWER))).toHaveLength(2);
  });
}

test("/retry without an earlier message asks Claude nothing", async () => {
  const chat = fakeChat(user);
  await chat.send("/retry");

  expect(prompts()).toHaveLength(0);
  expect(chat.sent).toHaveLength(1);
});

// ============== /stop, /new and ! before the query ==============

for (const command of ["/stop", "/new"]) {
  test(`${command} during the transcription cancels the request`, async () => {
    const chat = fakeChat(user);
    const voice = chat.send(VOICE);
    await until(() => existsSync(WHISPER_STARTED));
    await chat.send(command);
    await voice;

    expect(existsSync(WHISPER_FINISHED)).toBe(false); // ended, not awaited
    expect(prompts()).toHaveLength(0);
    expect(chat.sent.join("\n")).toContain("Abgebrochen");

    // The cancellation does not carry over to the next message
    await chat.send("Was ist Gnade?");
    expect(prompts()).toHaveLength(1);
  });
}

for (const [kind, message] of Object.entries(DOWNLOADS)) {
  test(`/stop during the download cancels the request (${kind})`, async () => {
    const download = slowDownload();
    const chat = fakeChat(user);
    const handled = chat.send(message);
    await until(() => download.started === 1);
    await chat.send("/stop");
    await handled;
    expect(download.finished).toBe(0); // ended, not awaited
    if (kind === "album") await Bun.sleep(1200); // MEDIA_GROUP_TIMEOUT

    expect(prompts()).toHaveLength(0);
    expect(chat.sent.join("\n")).toContain("Abgebrochen");
    expect(chat.sent.join("\n")).not.toContain("❌");
  });
}

test("/stop while an album is collected cancels it", async () => {
  const chat = fakeChat(user);
  await chat.send(DOWNLOADS.album!); // returns before the album is complete
  await chat.send("/stop");
  await until(() => chat.sent.join("\n").includes("Abgebrochen"));

  expect(prompts()).toHaveLength(0);
});

test("/stop reaches every message of the user, also in another chat", async () => {
  const download = slowDownload();
  const direct = fakeChat(user);
  const group = fakeChat(user, { group: true });
  const handled = [
    direct.send(DOWNLOADS.photo!),
    group.send({ ...DOWNLOADS.photo, caption: "@lydia_test_bot Was ist das?" }),
  ];
  await until(() => download.started === 2);
  await direct.send("/stop");
  await Promise.all(handled);

  expect(prompts()).toHaveLength(0);
  expect(direct.sent.join("\n")).toContain("Abgebrochen");
  expect(group.sent.join("\n")).toContain("Abgebrochen");
});

test("a complete album still reaches Claude as one request", async () => {
  const chat = fakeChat(user);
  await chat.send({ ...DOWNLOADS.album, media_group_id: "complete" });
  await chat.send({ ...DOWNLOADS.album, media_group_id: "complete" });
  await until(() => chat.sent.includes(ANSWER));

  expect(prompts()).toHaveLength(1);
  expect(prompts()[0]).toContain("2 images");
});

test("a ! message replaces a voice message that is still transcribed", async () => {
  const chat = fakeChat(user);
  const voice = chat.send(VOICE);
  await until(() => existsSync(WHISPER_STARTED));
  await chat.send("! Was ist Gnade?");
  await voice;

  expect(prompts()).toHaveLength(1);
  expect(prompts()[0]).toContain("Was ist Gnade?");
  expect(chat.sent.join("\n")).not.toContain("Abgebrochen");
});

test("a voice message that is not stopped reaches Claude", async () => {
  const chat = fakeChat(user);
  await chat.send(VOICE);

  expect(prompts()).toHaveLength(1);
  expect(prompts()[0]).toContain("Gesprochene Frage");
});

// ============== During the query ==============

test("/stop during the query ends it silently and frees the session", async () => {
  const chat = fakeChat(user);
  const handled = chat.send("[hang]");
  await until(() => prompts().length === 1);
  await chat.send("/stop");
  await handled;

  expect(chat.sent.join("\n")).not.toContain("❌");
  await chat.send("Was ist Gnade?");
  expect(chat.sent).toContain(ANSWER);
});

test("the time limit is the one from config.ts", () => {
  expect(getSession(user).queryTimeoutMs).toBe(QUERY_TIMEOUT_MS);
});

for (const marker of ["[hang]", "[stall]", "[progress]"]) {
  test(`a request without progress ends at the time limit ${marker}`, async () => {
    getSession(user).queryTimeoutMs = 1500;
    const chat = fakeChat(user);
    await chat.send(marker);

    expect(chat.sent.join("\n")).toContain("zu lange gedauert");
    expect(getSession(user).isRunning).toBe(false);
    await chat.send("Was ist Gnade?");
    expect(chat.sent).toContain(ANSWER);
  }, 10_000);
}

test("a long request that makes progress is not cut off", async () => {
  getSession(user).queryTimeoutMs = 1500; // the eight steps take 2.4 s
  const chat = fakeChat(user);
  await chat.send("[steps]");

  expect(chat.sent.join("\n")).toContain("Schritt 8");
  expect(chat.sent.join("\n")).not.toContain("zu lange gedauert");
}, 10_000);
