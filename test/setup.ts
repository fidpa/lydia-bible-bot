/**
 * Preload for `bun test` (see bunfig.toml).
 *
 * Keeps a test run away from a bot that is installed on the same machine. Bun
 * loads `.env` before this file runs, so in a configured checkout process.env
 * already holds the live token and settings. Telegram, the Claude CLI, ffmpeg
 * and whisper-cli are replaced by stand-ins, everything else runs for real,
 * including the Agent SDK.
 */

import { afterAll, mock, spyOn } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import * as os from "os";
import { join } from "path";

const home = mkdtempSync(join(os.tmpdir(), "lydia-bible-bot-test-"));
const bin = join(home, "bin");
mkdirSync(bin);

// .env.example names the settings, so it is the list of variables to drop.
const envExample = readFileSync(join(import.meta.dir, "../.env.example"), "utf-8");
for (const [, name] of envExample.matchAll(/^#? ?([A-Z_]{4,})=/gm)) {
  delete process.env[name!];
}
delete process.env.CLAUDE_CODE_PATH;

function script(name: string, body: string): string {
  const path = join(bin, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

// ffmpeg: creates the output file, which is the last argument.
script("ffmpeg", 'for out; do :; done\n: > "$out"');

// whisper-cli: takes a second and marks its start and its end, so that a test can
// act during the transcription and see whether it was ended.
const whisper = script(
  "whisper-cli",
  `: > "${home}/whisper-started"\nsleep 1\n: > "${home}/whisper-finished"\necho "Gesprochene Frage"`
);
const whisperModel = join(home, "model.bin");
writeFileSync(whisperModel, "");

Object.assign(process.env, {
  HOME: home,
  // config.ts puts its extra paths in front unless they are listed already.
  // The stand-in for ffmpeg has to stay ahead of an installed one.
  PATH: [
    bin,
    process.env.PATH,
    `${home}/.local/bin`,
    `${home}/.bun/bin`,
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
  ].join(":"),
  TELEGRAM_BOT_TOKEN: "test-token-not-real",
  TELEGRAM_ALLOWED_USERS: Array.from({ length: 50 }, (_, i) => i + 1).join(","),
  CLAUDE_WORKING_DIR: home,
  ALLOWED_PATHS: home,
  CLAUDE_CLI_PATH: join(import.meta.dir, "helpers/claude-cli.ts"),
  WHISPER_CLI_PATH: whisper,
  WHISPER_MODEL_PATH: whisperModel,
});

// Without `env`, Bun.spawn looks programs up in the PATH the process was started
// with, and would find an installed ffmpeg instead of the stand-in.
const spawn = Bun.spawn;
spyOn(Bun, "spawn").mockImplementation(((cmd: string[], options: object) =>
  spawn(cmd, { env: process.env, ...options })) as typeof Bun.spawn);

// config.ts asks homedir(), which ignores later changes to process.env.HOME.
await mock.module("os", () => ({ ...os, homedir: () => home }));

// The download folder is a fixed path in /tmp that an installed bot shares, and
// utils.ts deletes old files there on import. There is no setting for it, hence
// the one replaced constant of our own.
const config = await import("../src/config");
const tempDir = join(home, "downloads");
mkdirSync(tempDir);
await mock.module("../src/config", () => ({ ...config, TEMP_DIR: tempDir }));

// Registered in a preload, so it runs once, after the last test file.
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});
