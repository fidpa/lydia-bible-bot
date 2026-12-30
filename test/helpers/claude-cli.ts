#!/usr/bin/env bun
/**
 * Stand-in for the Claude Code CLI. The real Agent SDK starts it and talks to it
 * over stdin and stdout, with the options session.ts passes.
 *
 * The protocol was read off Agent SDK 0.3.352 (2026-12-30): the SDK sends a
 * control request `initialize` and ends the session unless every option it
 * carries is confirmed with `<option>_applied`.
 *
 * Every prompt goes to $HOME/prompts.log, one JSON string per line. A marker in
 * the prompt picks the behaviour, without one it answers at once:
 *   [hang]      never answers
 *   [stall]     begins an answer and never ends it
 *   [progress]  never answers, but reports a running tool all the time
 *   [steps]     answers in eight steps of 300 ms
 *   [script]    plays the JSON list behind it: a string is a text, a pair is a text
 *               and how often it repeats, null is a tool call
 */

import { appendFileSync } from "fs";
import { join } from "path";

const session_id = "test-session";

function send(message: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function sendBlock(block: Record<string, unknown>): void {
  send({
    type: "assistant",
    session_id,
    parent_tool_use_id: null,
    message: { role: "assistant", content: [block] },
  });
}

function say(text: string): void {
  sendBlock({ type: "text", text });
}

function finish(result: string): void {
  send({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id,
    result,
    usage: { input_tokens: 1, output_tokens: 1 },
  });
}

async function answer(prompt: string): Promise<void> {
  if (prompt.includes("[hang]")) return;

  if (prompt.includes("[stall]")) {
    say("Hier beginnt meine Antwort.");
    return;
  }

  if (prompt.includes("[progress]")) {
    setInterval(() => {
      send({
        type: "tool_progress",
        session_id,
        tool_use_id: "tool-1",
        tool_name: "mcp__bible__bible_lookup",
        parent_tool_use_id: null,
        elapsed_time_seconds: 1,
      });
    }, 100);
    return;
  }

  if (prompt.includes("[steps]")) {
    for (let step = 1; step <= 8; step++) {
      await Bun.sleep(300);
      say(`Schritt ${step}. `);
    }
  }

  const script = prompt.split("[script]")[1];
  if (script) {
    for (const step of JSON.parse(script) as (string | [string, number] | null)[]) {
      if (typeof step === "string") say(step);
      else if (step) say(step[0].repeat(step[1]));
      else sendBlock({ type: "tool_use", id: "tool-1", name: "WebSearch", input: { query: "x" } });
    }
    finish("");
    return;
  }

  say("Hier ist meine Antwort.");
  finish("Hier ist meine Antwort.");
}

const answers: Promise<void>[] = [];

for await (const line of console) {
  if (!line) continue; // the SDK ends its input with an empty line
  const message = JSON.parse(line);

  if (message.type === "control_request") {
    const { subtype: _, ...options } = message.request;
    const applied = Object.keys(options).map((name) => [
      `${name.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase())}_applied`,
      true,
    ]);
    send({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: message.request_id,
        response: Object.fromEntries(applied),
      },
    });
  }

  if (message.type === "user") {
    const { content } = message.message;
    const prompt: string =
      typeof content === "string"
        ? content
        : content.map((block: { text?: string }) => block.text ?? "").join("");
    appendFileSync(join(process.env.HOME!, "prompts.log"), JSON.stringify(prompt) + "\n");
    answers.push(answer(prompt));
  }
}

// Like the real CLI, end once the input is closed and everything is answered.
await Promise.all(answers);
process.exit(0);
