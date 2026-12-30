/**
 * Which messages the chat shows after an answer. session.ts streams a text only
 * from 21 characters on and not within 500 ms of the previous update, so these
 * tests are about the texts that were never streamed.
 *
 * The users start at 40, because requests.test.ts counts up from 1 and rate
 * limit and session are per user.
 */

import { beforeEach, expect, test } from "bun:test";
import { fakeChat } from "./helpers/telegram";

let user = 40;

beforeEach(() => {
  user++;
});

const TOOL = null;
const INTRO = "Ich schlage die Stelle kurz nach.";

/** The message that makes the stand-in for Claude play these steps. */
function script(...steps: (string | [string, number] | null)[]): string {
  return `[script]${JSON.stringify(steps)}`;
}

test.each(["Ja.", "Gern geschehen!", "Genau zwanzig Zeich.", "Einundzwanzig Zeichen"])(
  "an answer arrives exactly once: %s",
  async (answer) => {
    const chat = fakeChat(user);
    await chat.send(script(answer));

    expect(chat.visible()).toEqual([answer]);
  }
);

test("a text right after a tool call arrives", async () => {
  const closing = "Die Stelle steht im Epheserbrief, Kapitel 2.";
  const chat = fakeChat(user);
  await chat.send(script(INTRO, TOOL, closing));

  expect(chat.visible()).toEqual([INTRO, closing]);
});

test("a text above the Telegram limit arrives in full right after a tool call", async () => {
  const chat = fakeChat(user);
  await chat.send(script(INTRO, TOOL, ["Gnade ", 1500]));

  expect(chat.visible()[0]).toBe(INTRO);
  expect(chat.visible().slice(1).join("").trim()).toBe("Gnade ".repeat(1500).trim());
  expect(chat.rejected).toEqual([]);
});

test("a blank text before a tool call sends nothing", async () => {
  const chat = fakeChat(user);
  await chat.send(script("\n\n", TOOL, "Ja."));

  expect(chat.visible()).toEqual(["Ja."]);
  expect(chat.rejected).toEqual([]);
});

test("a short answer arrives as plain text if Telegram rejects the HTML", async () => {
  const chat = fakeChat(user, { rejectHtml: true });
  await chat.send(script("Ja."));

  expect(chat.visible()).toEqual(["Ja."]);
});
