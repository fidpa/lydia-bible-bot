# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.6.0] - 2026-12-30: Short answers arrive, /stop works, and sessions are isolated

A session now loads only the MCP servers from `mcp-config.ts`, so a deployment
that relied on servers from the user or project settings has to add them there.
There are no new or removed environment variables. A deployment picks up the
changes on the next restart, after `bun install`.

### Security

- **Startup errors no longer print the bot token.** The console redaction from
  1.5.11 does not reach errors that Bun prints itself. When `bot.api.getMe()`
  fails at startup (the top-level `await` in `src/index.ts`, for example with
  Telegram unreachable), Bun writes the nested fetch error with its `path`, and
  with it the token, straight to stderr. `src/utils.ts` now routes
  `uncaughtException` and `unhandledRejection` through `console.error` and ends
  the process with exit code 1 as before, so a supervisor with a restart policy
  keeps restarting the bot. Measured with the real grammY client against an
  unreachable port and a dummy token: 1 token-shaped string in the output on
  1.5.11, 0 now, exit code 1 in both cases
- **The Claude subprocess no longer inherits the bot token.** `src/config.ts`
  reads `TELEGRAM_BOT_TOKEN` once and deletes it from `process.env`. The Claude
  CLI and its Bash tool inherit the environment, and under `bypassPermissions` a
  group member could have had the agent print the token. Only `config.ts` reads
  the variable. Measured: after loading `config.ts` the token is still read, and
  a child process started with `child_process` does not see it. `Bun.spawn`
  without an `env` option still passes on the original start environment (ffmpeg
  and whisper in `utils.ts`, which print nothing of it), and the token stays
  readable through `.env` and `ps eww` from the agent's Bash tool.
  `docs/security-limitations.md` lists both
- **A session loads only the MCP servers from `mcp-config.ts`.** The session
  passes `strictMcpConfig: true`. Without it, `settingSources: ["user",
  "project"]` also loads the MCP servers configured on the machine, and under
  `bypassPermissions` any group member could make the agent call them. Measured
  with `mcpServerStatus()` twelve seconds after the start of an SDK session with
  an empty `mcpServers`, one run each: 3 servers connected without the option
  (`chrome-devtools`, `etherpad`, `omnifocus` on the test machine), none with it.
  A deployment that relied on MCP servers from the user or project settings
  loses them; they belong in `mcp-config.ts`
- **The session settings no longer show up in the process list.** The session
  passes `settingsDelivery: "initialize"`, which sends `settings` over stdin
  instead of the command line. Measured with `ps` seven seconds after the start
  of a session: the setting appeared in the command line of 1 process without the
  option, in none with it. With SDK 0.3.352 and an explicit
  `pathToClaudeCodeExecutable`, which the bot sets whenever it finds an installed
  `claude`, the SDK also prints the deprecation warning
  `CLAUDE_SDK_SETTINGS_ARGV_DEPRECATED` without the option and none with it

### Changed

- **`@anthropic-ai/claude-agent-sdk` 0.3.345 -> 0.3.352** (published
  2026-12-17), range `^0.3.352`. Newer releases up to 0.3.358 are on npm and not
  part of this one. `bun.lock` changes by 11 insertions and 9 deletions.
  `bun install --frozen-lockfile`, the type check and the bundle probe pass. The
  type check also passes on 0.3.345 with the two new session options, so the bump
  is not a requirement for them
- **The bot has tests, and the CI runs them.** `bun run test` sends messages
  through the handlers with the real grammY `Bot` and the real Agent SDK.
  Telegram, the Claude CLI, ffmpeg and whisper-cli are replaced by stand-ins. The
  tests cover how a request is repeated, cancelled and timed out, and which
  messages the chat shows after an answer

### Fixed

- **Short answers reach the chat.** An answer of up to 20 characters, such as "Gern
  geschehen!", was logged as complete but never sent. The same happened to a text
  that followed less than 500 ms after the previous one, for example after a quick
  tool call. The end of a text segment now creates the message if no streaming
  update has done so before (`src/handlers/streaming.ts`). Ported from
  [cc-telegram-bot v1.4.4](https://github.com/fidpa/cc-telegram-bot/releases/tag/v1.4.4)
- **`/retry` sends the last message again.** It confirmed with "Wird
  wiederholt..." and then did nothing. The command copied the grammY context with
  a spread, which drops `from` and `chat` because they are getters on the
  prototype, and the text handler returned without them
- **`/stop` and `/new` work during a download and a transcription.** Before the
  request reached Claude, both only set a flag and cleared it again after
  100 ms, so the request ran anyway. For photos, videos, audio files and
  documents the download was not covered at all. Each message now has an abort
  signal of its own from the download on, which also ends ffmpeg and whisper-cli.
  The chat shows "Abgebrochen." An album can be stopped while the bot still waits
  for its other pictures
- **A `!` message replaces a voice message that is still being transcribed.** Both
  went to Claude before, for the same reason
- **A request that hangs ends after three minutes.** `QUERY_TIMEOUT_MS` existed
  but was never read, so an unreachable Bible endpoint kept the session busy and
  held back every further message in the chat. The limit counts from the last
  message, tool result or thinking event, so a long answer with many lookups is
  not cut off. The user is told that the request took too long
- **The privacy notice says what is stored, and for how long.** Anyone who uses
  the text from `docs/datenschutz.md` in a group should replace it, because three
  statements were wrong or missing:
  - Anthropic does not process the messages "transiently". According to
    [its documentation](https://code.claude.com/docs/en/data-usage) it keeps them
    for 30 days, or for 5 years on a consumer account that allows training. The
    notice also ruled out training for every account
  - The audit log holds message and answer in full, not shortened. Only
    `AUDIT_LOG_JSON=false` cuts them after 500 characters
  - Claude Code writes every conversation to `~/.claude/projects/` in full and
    keeps it for 30 days by default. `docs/sessions.md` tells the operator where
    the files are
- **The privacy notice is a template with marked gaps.** The bot name, Anthropic's
  retention period and the sentence on training depend on the deployment. A table
  at the top says what to fill in for which account. The notice also no longer
  claims that the hosted Bible server belongs to the operator of the bot
- **The privacy notice no longer names a model the bot does not run.** It said
  Sonnet 4.5 in three places, while the default is `claude-sonnet-5` and
  `CLAUDE_MODEL` can set any other. It now names Claude by Anthropic without a
  version
- **`docs/sessions.md` states the session limit correctly.** The bot keeps five
  sessions for all users together, not five per user

## [1.5.11] - 2026-12-18: Console output no longer carries the bot token

One security fix and a dependency update within the declared range. There are no
configuration changes. A deployment picks up both on the next restart, after
`bun install`.

### Security

- **Console output is redacted before it is printed.** Until now only the audit
  log was redacted. Libraries log on their own, past `bot.catch` and the audit log:
  the grammY runner prints a failed `getUpdates` call with `console.error`, and the
  nested fetch error carries the request URL, including the bot token, in its
  `path` property. With the bot running under a LaunchAgent or systemd, that line
  ends up in the service log. `src/utils.ts` now wraps `console.log`, `info`,
  `warn`, `error` and `debug` once at startup, and `src/index.ts` imports it ahead
  of the runner. Strings are redacted directly. Objects are formatted with
  `util.inspect` at depth 5 first, so the nested property is covered, and
  redacted afterwards. `redactSecrets()` also matches anything shaped like a
  Telegram bot token (eight to ten digits, a colon, 35 characters), so a token
  that was rotated out of the configuration is caught as well. Measured with a
  probe that logs a token-shaped value once inside a string and once as
  `cause.path` of a nested error: both come out as `[REDACTED]`, ordinary
  arguments are printed unchanged, and no token-shaped string is left in the
  output (a synthetic error, not a run of the real runner). The cost is that
  objects reach the console as their `inspect` string, and anything nested deeper
  than five levels is shown as `[Object]`. `SECURITY.md` and
  `docs/security-limitations.md` now say that the console is covered too

### Changed

- **Dependencies updated within their declared ranges.**
  `@anthropic-ai/claude-agent-sdk` moves from 0.3.331 to 0.3.345 (the range in
  `package.json` is now `^0.3.345`). `bun.lock` also moves transitive packages
  (53 lines added, 45 removed), among them `@anthropic-ai/sdk` 0.116.0 -> 1.20.0,
  `@hono/node-server` 1.19.9 -> 2.1.11 and `@types/node` 25.2.3 -> 26.6.12.
  `bun install --frozen-lockfile`, the type check and the bundle probe pass on the
  result

## [1.5.10] - 2026-11-24: The type check runs on TypeScript 7

A development-tooling release. A running bot does not change, and there are no
configuration changes.

### Changed

- **The type check runs on TypeScript 7.** `typescript` moves from 5.9.3 to
  `^7.0.2`, the native compiler, and from `peerDependencies` to `devDependencies`.
  TypeScript 7 ships its compiler as one native package per platform, and
  `bun.lock` now pins all of them, including the Linux x64 build the CI installs
  with `--frozen-lockfile`. Bun runs the `.ts` sources
  itself, so a running bot does not change. `tsconfig.json` gains
  `"types": ["bun"]`, because TypeScript 7 defaults `types` to an empty list:
  without the entry the check reports 52 errors, 43 of them TS2868 for the
  unknown `Bun` global, with it none, and a deliberate type error is still
  reported. Measured on the same machine: 0.31 s per check instead of 1.10 to
  1.26 s with TypeScript 5.9.3. TypeScript 7.0 ships without the language service
  API, so an editor set to the workspace TypeScript version needs TypeScript 7
  support (in VS Code, the TypeScript 7 extension). The README badge and stack
  table say TypeScript 7

## [1.5.9] - 2026-11-24: Bot sessions no longer receive the account's claude.ai connectors

One security fix, dependency updates within their declared ranges, and a note in
`AGENTS.md`. No configuration changes. A deployment picks up the fix on the next
restart, after `bun install`. The Bible tools are unaffected, since they come from
`mcp-config.ts`; an installation that reached other tools through a claude.ai
connector loses them, and MCP servers it needs belong in `mcp-config.ts` or in the
user or project settings.

### Security

- **Bot sessions no longer receive the account's claude.ai connectors.** The Claude
  CLI attaches the connectors configured on the claude.ai account (Gmail, Google
  Drive, Calendar and any others) to every Agent SDK session. Under
  `bypassPermissions` the agent could call them without a prompt, triggered by a
  Telegram message, and in a group that means by any allowed member. The session
  now passes `settings: { disableClaudeAiConnectors: true }`. A `true` from any
  settings source wins, so no `settings.json` can switch the connectors back on.
  Measured with `mcpServerStatus()` ten seconds after the start of an SDK session
  on 0.3.331 and Claude CLI 2.1.325, three runs each: seven `claude.ai` servers
  without the setting (four connected, three awaiting authentication), none with
  it. The init message alone is not a reliable check, because the connectors load
  asynchronously and were missing from it in four of eight runs without the
  setting. `SECURITY.md` now says which MCP servers a session can reach. Ported
  from [cc-telegram-bot v1.4.1](https://github.com/fidpa/cc-telegram-bot/releases/tag/v1.4.1)
  and upstream
  [linuz90/claude-telegram-bot@15ef689](https://github.com/linuz90/claude-telegram-bot/commit/15ef6893fd20fb8ae4b69060bf4f4df07880f337)

### Changed

- **Dependencies updated within their declared ranges.**
  `@anthropic-ai/claude-agent-sdk` 0.3.314 -> 0.3.331, `@modelcontextprotocol/sdk`
  1.30.0 -> 1.32.2, `grammy` 1.45.1 -> 1.48.0, `zod` 4.4.3 -> 4.6.7 and
  `@types/bun` 1.3.9 -> 1.4.5. The SDK's one breaking change in this range, hook
  options must be arrays (0.3.327), does not affect the bot, which sets no hooks.
  Since 0.3.330 the SDK warns with `settings_not_in_effect` when `settings` fails
  validation, so a silently ignored `disableClaudeAiConnectors` would show up.
  TypeScript stays on 5.9 in this release

### Documentation

- **`AGENTS.md` says how to write files.** A step that reads the file or reports
  success must wait for the write: `writeFileSync` in synchronous functions,
  `await Bun.write` in async ones, never a bare `Bun.write(...)`. This is the rule
  behind the three fixes in 1.5.8

## [1.5.8] - 2026-11-01: Files are on disk before the next step reads them

Three writes started without waiting for the file to be complete. Two of them fed
the file straight to another program in the export script, the third reported the
session history as saved before it was. All three now write synchronously. A
running deployment picks up the session fix on the next restart; the export
script needs nothing.

### Fixed

- **`scripts/export-chat.ts` finishes writing the Markdown file and the Word
  reference template before pandoc and unzip read them.** Both writes used
  `Bun.write` without `await` inside the synchronous `main()`, and the next step
  started a child process on the same path with `Bun.spawnSync`. Nothing
  guaranteed the bytes were on disk by then, so pandoc could read an incomplete
  Markdown file and unzip an incomplete `reference.docx`, which shows up as an
  occasional empty or failed export. Both calls now use `writeFileSync`, as the
  script already did for `styles.xml`. Reported in #1
- **Saving the session history completes before the bot says so.**
  `saveSession()` in `src/session.ts` also called `Bun.write` without `await`:
  "Session saved" was logged before the write finished, and a failed write
  escaped the surrounding `try/catch` as an unhandled rejection instead of the
  intended warning. It now uses `writeFileSync`, so a failure reaches the
  existing warning

## [1.5.7] - 2026-10-30: The bot runs the installed Claude CLI

The bot located the installed `claude` binary at startup and then never used it.
Unless `CLAUDE_CODE_PATH` was set, every query ran on the Claude Code binary
bundled with the Agent SDK, which only changes with an SDK release. It now runs the installed one, which updates itself.
A deployment with `claude` on its `PATH` switches to that binary on the next
restart; one without keeps the bundled binary as before.

### Fixed

- **`CLAUDE_CLI_PATH` now decides which Claude CLI runs, as documented.**
  `src/config.ts` resolved the path from `CLAUDE_CLI_PATH` or `PATH`, but
  `src/session.ts` passed `pathToClaudeCodeExecutable` only from
  `CLAUDE_CODE_PATH`, so the resolved path was dead and the SDK always started
  its bundled binary. That binary rejects models released after the SDK: on a
  running deployment, the bundled Claude Code 2.1.233 answered requests for
  `claude-opus-5-5` with HTTP 400 on 2026-10-30. The session now passes the
  resolved path. `CLAUDE_CODE_PATH` keeps working as a fallback name for the same
  setting. When neither variable is set and `claude` is not on `PATH`, the path
  stays unset and the SDK uses its bundled binary. The hard-coded
  `/usr/local/bin/claude` fallback is gone: now that the path reaches the SDK, it
  would point it at a binary that need not exist there
- **`.env.example` and the README configuration table say what the variable
  controls**, including the fallback to the bundled binary

### Changed

- **`@anthropic-ai/claude-agent-sdk` goes from `^0.3.233` to `^0.3.314`.** The
  lockfile resolves 0.3.314, which bundles Claude Code 2.1.314 for deployments
  without an installed CLI. No other dependency changed. Verified with the CI
  commands: `bun install --frozen-lockfile` reports no changes, `bun run
  typecheck` passes, and the bundle build of all three entry points succeeds

## [1.5.6] - 2026-08-29: The README counts what the audit record counts

The README claimed a hardening number no source in the repository backs, and its
configuration table missed seven variables that `.env.example` documents. Both
now match the repository's own records. Nothing in the bot changed; a running
deployment needs no action.

### Fixed

- **The unsourced "13 hardening measures" is gone from all three places it
  appeared.** No count in the repository arrives at 13: the audit record in
  `docs/security-limitations.md` says 17 findings, 17/17 addressed, 7 of them
  with known limitations, and the README's own Security section enumerates six
  layers plus five additional measures. The intro, the feature list, and the
  credits now cite those two counts and nothing else
- **The configuration table lists every variable from `.env.example`.**
  `ANTHROPIC_API_KEY`, `AUDIT_LOG_JSON`, `CLAUDE_CLI_PATH`,
  `RATE_LIMIT_ENABLED`, `THINKING_KEYWORDS`, `THINKING_DEEP_KEYWORDS`, and
  `WHISPER_CLI_PATH` were documented there but missing from the table

### Changed

- **Wording and typography pass against the workbench README quality
  standards.** The problem-intro template reads as plain prose, the
  "Security-First" feature label states the factual count instead of a slogan,
  feature and see-also separators are unified to colons, and arrows and
  copyright signs are plain ASCII. Content unchanged beyond the count fixes
  above

## [1.5.5] - 2026-08-27: Removal entries stop pointing at the history, and the editorial section states what holds

An entry about material that should never have been public can end up describing where it
still is. The file leaves the working tree but stays in the history, so a note about what
remains reachable turns a missed artefact into a signposted one. A release page has the
same problem with its own bookkeeping: how long something was wrong, and how many statements
a check did not survive, address the maintainer rather than the reader, and they crowd out
the corrections themselves.

Nothing in the bot changed. No handler, command, environment variable or measured value is
touched; a running deployment needs no action.

### Changed
- **Entries about removed material name what went and why, and stop there.** Where an entry
  described a file taken out of the repository, the notes on where it can still be found are
  gone. What was removed, and why it did not belong in a public showcase, is unchanged.
- **The `[1.5.4]` section opens with what was put right, not with a count of what was
  wrong.** Its introduction no longer carries the number of entries the pass rewrote, the
  number of figures that did not hold, or the span of time they had stood. Every correction
  stays where it was, as its own entry with its effect and its anchor in the code. The
  headline carried the tally as well; the published title of `v1.5.4` was set to match.

### Upgrade notes

Nothing to do. This release changes changelog text only.

## [1.5.4] - 2026-08-27: Release notes rewritten to lead with effect

Every entry in this file was rewritten against the release-message rules this portfolio
works to: each entry now opens with a bold line that says what changes for an operator, the
implementation follows in the paragraph below it, and every entry about code names a file,
function or config variable.

The rewrite also checked the numbers against the code and the tags they describe; they are
corrected below where the repository contradicted them, listed rather than silently fixed.

No measured value, path or function name was changed other than the corrections named here.
Version 1.2.4 received the section it never had.

### Fixed
- **The security audit arithmetic did not add up, and said so on the release page since February.**
  The 1.0.0 entry, its release body and `README.md` all stated "17 findings, 13 of which I
  hardened directly, with the remaining 7 documented transparently", which totals 20.
  Recounted against `docs/security-limitations.md` at tag `v1.0.0`: the file lists seven
  limitations, of which five carry an audit ID (C1, C2, C3, M3, M5) and two carry none. So
  twelve of the seventeen findings were fixed outright and five are documented as accepted
  limitations. The 1.0.0 entry also claimed the findings were "all addressed", which
  contradicts the same file's opening sentence, "deliberately left unresolved".
- **The em-dash density that justified the 1.4.1 rewrite was roughly twice the measured value.**
  The entry claimed 31.0 em dashes per 10,000 characters in `CLAUDE.md`. Counted against tag
  `v1.4.0`, the state that entry describes, `CLAUDE.md` held 12 em dashes in 7,353 characters,
  which is 16.3 per 10,000; across all four files the entry names it is 14.6. The figure for
  the bot's own replies (35.2 per 10,000 across 48 answers) is a one-off sample taken outside
  this repository and cannot be reproduced from it; it is now marked as such.
- **The 1.1.0 voice trigger window was stated as five minutes and is 5.5.**
  `VOICE_TRIGGER_EXPIRY_MS` in `src/security.ts` has been `5.5 * 60 * 1000` since that
  release. The release body had the reasoning right (30 seconds of reaction time plus up to
  five minutes of recording), the changelog entry rounded it down.

### Added
- **Version 1.2.4 has a changelog section.** The release that added the missing 1.1.0 to
  1.2.3 sections omitted its own. Its link reference at the foot of this file had existed
  since February, the section had not. It is reconstructed below from the release body and
  the tag.

### Changed
- **Release bodies on GitHub are now the verbatim changelog section, and the titles carry a
  headline.** All fifteen releases had a title that repeated the version number already shown
  next to it in the release list. The bodies of 1.0.0 through 1.2.4 had drifted from their
  sections, and the bodies of 1.2.2 and 1.2.3 were written in German while the rest of the
  repository is English.
- **This file is plain ASCII.** Em dashes, arrows, the greater-or-equal sign and emoji are
  replaced by the words or punctuation they stood for. Where an entry quoted a German status
  string containing emoji, it now describes the string instead of reproducing it.

## [1.5.3] - 2026-08-16: Adaptive thinking, and the Bible status line tells lookup from original-language work

### Changed
- **The default model is `claude-sonnet-5`.** It was `claude-sonnet-4-6`. The variable that
  sets it was undocumented before; `CLAUDE_MODEL` is now listed in `.env.example`,
  `README.md` ("Configuration") and `AGENTS.md`.
- **Thinking depth is no longer capped by a token budget, so short questions cost less and
  hard ones are not cut off.** `maxThinkingTokens` (0 / 10,000 / 50,000) in `src/session.ts`
  is replaced by `thinking: { type: "adaptive" }` plus an `effort` level, so the model decides
  when to think and the keyword tiers only set how deep: no match gives `low`,
  `THINKING_KEYWORDS` gives `high`, `THINKING_DEEP_KEYWORDS` gives `xhigh`. The `/status`
  label (`off` / `normal` / `deep`) is unchanged. `.env.example` no longer advertises
  "50k tokens" for the deep tier.
- **The Telegram status line now says whether Lydia is looking a verse up or working in the
  original languages.** `bible_lookup`, `bible_search` and `bible_crossrefs` render as the
  scripture-browsing line, `bible_original`, `bible_concordance` and `bible_compare` as the
  original-text line; before, all six shared one line. The match in `src/formatting.ts` is on
  the tool name rather than the server prefix, since one server serves both, and both the
  `mcp__bible__` and `mcp__bibelstudium__` prefixes are recognised, so renaming the server key
  in `mcp-config.ts` or adding a second Bible server no longer falls back to the generic MCP
  format without saying so. `bible_search` shows its search term again, which the shared
  branch had lost.
- **Installing no longer emits a peer-dependency warning.** `@anthropic-ai/claude-agent-sdk`
  goes from `^0.3.158` to `^0.3.233` (required for `effort` and adaptive thinking),
  `@modelcontextprotocol/sdk` from `^1.25.1` to `^1.30.0`, `grammy` from `^1.38.4` to
  `^1.45.1`, `zod` from `^4.2.1` to `^4.4.3`, and the `typescript` peer range from `^5` to
  `^5.9.3`. This clears the warning noted in 1.5.2: the SDK asks for
  `@modelcontextprotocol/sdk` `^1.29.0` and now gets 1.30.0. Verified with the CI commands:
  `bun install --frozen-lockfile` reports no changes, `bun run typecheck` passes, and the
  bundle build of all three entry points succeeds.

### Added
- **A second Bible server can be added without the weaker of two answers winning by chance.**
  `DISALLOWED_TOOLS` in `src/config.ts` is wired to the SDK's `disallowedTools` option. It is
  empty by default, since only one Bible server is configured. It exists for the case where a
  second one is enabled: two servers mean two plausible candidates for the same question, and
  the weaker answer is indistinguishable from the better one once it arrives. Blocking the
  redundant tools by name is reliable in a way a system-prompt rule is not.
- **The seven Bible tools are documented well enough to tell a complete citation from a
  truncated one.** The Bible section of `AGENTS.md` documents each tool in full instead of
  only naming them. It covers the response fields that decide whether a citation is complete
  or truncated without notice (`gekuerzt`, `abschnitt_gekuerzt`, `verse_einzeln`,
  `fussnoten`), and the four traps that cost time when read wrong: `treffer` counts verses
  rather than word occurrences, `kjv_woerter` describes the King James rather than the
  original-language word, a missing `bezeugung` means "no data" rather than "unattested", and
  STEPBible's "Byz" is not the same text as the byzantine edition the same call returns. A
  new section covers the four MCP resources, naming `bible://uebersetzungen` as the authority
  for which edition requires which attribution.
- **Seven behaviours that break on innocent-looking edits are written down.** `AGENTS.md`
  gains "Architecture Decisions" and "Gotchas & Anti-Patterns", documenting the handler guard
  sequence, the streaming state machine, sequentialize bypasses and the file-based ask_user
  IPC. Among the seven: a single `*` becomes bold in `markdownToHtml` but italic in
  `inlineToHtml`, and chunk splitting can cut an HTML tag in half.
- **Switching Claude accounts no longer requires reading the source.**
  `docs/sessions.md` gains a "Claude-Authentifizierung" section covering CLI OAuth versus
  `ANTHROPIC_API_KEY`, how to switch accounts, and where the token is and is not stored.

## [1.5.2] - 2026-08-11: A lockfile eleven months out of date, and CI that will now catch the next one

The lockfile still described the dependency tree of May 2026. Its workspace block recorded
`@anthropic-ai/claude-agent-sdk: ^0.1.76` and resolved 0.1.77, the range that 1.3.0 had
replaced with `^0.3.158`; the file had not been regenerated since. CI did not notice because
the lockfile check had been switched off with a comment explaining why.

### Fixed
- **A clean checkout now installs the dependencies the project actually declares.**
  `bun.lock` was regenerated and matches `package.json`. It resolves
  `@anthropic-ai/claude-agent-sdk` 0.3.227, with the SDK's platform packages in place of the
  `sharp` optional dependencies the old version pulled in, and `@anthropic-ai/sdk` 0.116.0 as
  a new transitive dependency. `grammy`, `zod` and `@modelcontextprotocol/sdk` are unchanged.
  Verified afterwards: `bun install --frozen-lockfile` reports no changes, `bun run typecheck`
  and the bundle build of all three entry points pass. One warning remains: the SDK declares a
  peer dependency on `@modelcontextprotocol/sdk` `^1.29.0`, while this project pins `^1.25.1`
  and resolves 1.26.0. Nothing observed has broken, and raising that range is a separate
  change.
- **CI fails on a drifted lockfile again instead of resolving whatever is current.**
  `.github/workflows/lint.yml` installs with `--frozen-lockfile`. The comment explaining why
  the flag had been omitted is gone with it.

## [1.5.1] - 2026-08-09: The Bible endpoint and its English-language alternative are findable from the README

### Changed
- **Readers can now find the Bible server this bot queries, and one that serves English.**
  The "See Also" section of `README.md` names
  [bibelstudium-mcp](https://github.com/fidpa/bibelstudium-mcp), the endpoint in use since
  1.5.0, and points readers who need English text at
  [studybible-mcp](https://github.com/djayatillake/studybible-mcp), the most-starred Bible MCP
  server on GitHub (72 stars, checked 2026-08-09). Neither was discoverable from that section
  before.
- **The English-language server can be enabled without hitting its two known traps first.**
  `mcp-config.example.ts` carries a commented-out entry for it. Its hosted endpoint needs the
  trailing slash, because `/mcp` answers 307 and redirects to plain `http://`, and its 22
  tools are named `word_study`, `lookup_verse`, `search_by_strongs` and so on rather than
  `bible_*`, which means the citation rules in `CLAUDE.md` do not cover them until they are
  extended.

## [1.5.0] - 2026-08-09: Bible data comes from a hosted endpoint, and the repository has CI

Verse lookups no longer read from a SQLite database built at setup time. They go to the
hosted [bibelstudium-mcp](https://github.com/fidpa/bibelstudium-mcp) endpoint, which serves
seven read-only tools where the embedded server served one. The embedded server and its
download step are removed, which is a breaking change for anyone upgrading from 1.4.x: verse
lookups now require network access.

### Added
- **A push or pull request against `main` is checked before it is merged.**
  `.github/workflows/lint.yml` is the first CI this repository has had. It runs
  `bun install`, `bun run typecheck` and a bundle build of all three entry points, with the
  same commands the release checklist runs locally. The eleven releases before this one were
  cut without an automated check; verified by `git ls-tree`, which finds no
  `.github/workflows/` entry at any tag before `v1.5.0`.

### Changed
- **Lydia can now work in the original languages, compare editions and search the full text,
  where she could only look verses up.** Bible data comes from the hosted
  [bibelstudium-mcp](https://github.com/fidpa/bibelstudium-mcp) endpoint
  (`https://mcp.bibelstudium-mcp.de/mcp`, verified against server version 0.6.15) instead of
  the embedded MCP server. Seven read-only tools replace the single `bible_lookup`: verse
  text, original-language text with morphology, concordance, cross-references, full-text
  search, edition comparison, server info. The default translation stays Schlachter 2000, and
  each response carries the attribution its licence requires in `quellen`.
- **The translations Lydia offers are the ones a source actually serves.** `CLAUDE.md` names
  Schlachter 2000, Schlachter 1951, Luther 1912, Elberfelder 1871 and Menge 1939. The old
  entry offered Lutherbibel 2017 and Elberfelder 2006, which no configured source ever
  delivered. New rules cover the other six tools, the verbatim cap of the Schlachter editions,
  and the attribution field.
- **The privacy notice names the Bible endpoint as a data destination.**
  `docs/datenschutz.md` records that it receives a reference or a search term, and not the
  message text, the name or the Telegram ID.
- **Word study and search show their subject in the Telegram status line**, which the
  book-and-chapter format could not display because those two calls carry neither.
- **The licence file states where Bible text comes from now that it is not in the
  repository.** `THIRD_PARTY_LICENSES.md` gains a "Bible Data" section naming the endpoint,
  the editions it serves and the licence each one carries, and points at that project's own
  licence table for the original-language, lexicon and cross-reference data.

### Removed
- **Breaking: verse lookups require network access, and the local Bible database is gone.**
  `bible_mcp/` (server, one-time download script, book-name aliases) and the setup step that
  built its SQLite database are removed. Anyone upgrading from 1.4.x can delete the directory
  and its `bible_mcp/data/` database. Without network access Lydia says so instead of quoting
  from memory.

### Upgrade notes
- Delete `bible_mcp/` and `bible_mcp/data/` after upgrading; nothing reads them any more.
- The host running the bot needs outbound access to `https://mcp.bibelstudium-mcp.de/mcp`.
  There is no local fallback: without it, verse lookups fail and Lydia reports the failure
  rather than answering from the model's memory.

## [1.4.1] - 2026-08-01: The em-dash tic is removed at its source, the system prompt

Lydia reproduced the punctuation habits of her own system prompt. A one-off sample of 48 bot
answers, taken outside this repository and therefore not reproducible from it, put the em-dash
density of her replies at 35.2 per 10,000 characters. `CLAUDE.md` at tag `v1.4.0` held 12 em
dashes in 7,353 characters, which is 16.3 per 10,000; across the four files this release
touches it is 14.6. The prompt was the source of the tic, so the prompt is where it was fixed.

### Changed
- **Lydia stops writing em dashes, because the files that shape her voice no longer contain
  them.** The em dashes are removed from `CLAUDE.md`, `README.md`, `docs/lydia-quellen.md` and
  `docs/sessions.md`, and the affected passages are rewritten as full sentences. Four remain
  in `CLAUDE.md` and five in `docs/lydia-quellen.md`: the first four are the before-and-after
  examples of the new rule itself, the other five sit inside the titles of cited external
  pages, which are quoted as published.
- **The rule is written down so it survives the next edit of the prompt.** A new "Sprachlicher
  Stil" section in `CLAUDE.md` bans em and en dashes, gives before-and-after examples, and
  exempts Bible wording returned by `bible_lookup` so quotations are not reworded. It also
  covers filler openings and the "not X, but Y" formula.

### Removed
- **`docs/bible-mcp-research.md`**, internal research and planning notes that were not
  intended for a public showcase.

## [1.4.0] - 2026-06-27: Chat transcripts export to Markdown, Word and PDF

### Added
- **A stored chat can be handed to someone who does not use Telegram.**
  `scripts/export-chat.ts` exports a transcript to Markdown and, optionally, Word (`.docx`)
  and PDF through pandoc. The output is a cleaned-up question-and-answer dialogue with
  looked-up Bible verses as block quotes; questions are red (`C0392B`), answers green
  (`1E7A34`) in PDF and Word. PDF rendering uses `--pdf-engine=weasyprint`, which handles
  Hebrew and Greek where the default engine does not. Driven by the new `export-chat` package
  script; see the README section "Exporting Chat Transcripts".

## [1.3.1] - 2026-06-20: Lydia has a face in the Telegram contact list

### Added
- **A profile image**, `assets/Lydia.png`, also used as the Telegram avatar. It is
  AI-generated with DALL-E (OpenAI); the provenance is documented in
  `docs/lydia-quellen.md`.

## [1.3.0] - 2026-05-30: Answers come back again on current Claude CLI versions

### Changed
- **The bot stopped returning answers on Claude CLI 2.1.156 and later, without an error to
  show for it.** `@anthropic-ai/claude-agent-sdk` goes from `^0.1.76` to `^0.3.158`; the older
  SDK returned empty responses against those CLI versions, and returned them as success
  rather than as a failure.
- **The default model is `claude-sonnet-4-6`**, up from `claude-sonnet-4-5`.

## [1.2.4] - 2026-02-17: The documentation matches the code it describes

An audit of the project's own documentation found it describing an earlier state of the code
in several places, including a changelog that skipped five releases.

### Added
- **`docs/sessions.md`**, documenting how session state behaves.
- **`docs/lydia-quellen.md`**, the biblical sources behind the Lydia persona.
- **`docs/bible-mcp-research.md`**, Bible API research and implementation notes.

### Fixed
- **The changelog covers every released version except this one.** The 1.1.0 to 1.2.3
  sections were reconstructed from git history, five releases in total. The section for 1.2.4
  itself was omitted and is supplied by 1.5.4.
- **`AGENTS.md` describes the current architecture.** Its title, line count, and session path
  were corrected, and the `/voice` command and the `media-group.ts` handler were added.
- **`README.md` lists the handlers and documents that exist.** `media-group.ts` and the three
  new documents were added to the architecture tree, and the security finding count was made
  unambiguous. The count itself remained wrong until 1.5.4.
- **`CONTRIBUTING.md`** names `bible_mcp/` in the project structure.

## [1.2.3] - 2026-02-17: Markdown tables survive the trip into a Telegram chat bubble

### Added
- **Tables render legibly on a phone instead of wrapping into noise.**
  `formatMarkdownTable()` in `src/formatting.ts` converts markdown tables to Telegram HTML:
  tables up to 35 characters of total column width become an aligned `<pre>` block, wider ones
  a vertical card layout. Telegram wraps `<pre>` rather than scrolling it, which is what makes
  a wide `<pre>` table unreadable.
- **Bold and italic survive inside table cells**, through `inlineToHtml()` in the same file.

### Changed
- **The persona in `CLAUDE.md`** gained Bible citation guidelines, copyright compliance rules
  and formatting rules.

## [1.2.2] - 2026-02-17: Every user-facing message is German

### Changed
- **The messages a user is most likely to hit when something goes wrong are no longer
  English.** Rate limit, crash retry and stop confirmation were the last English strings; they
  are German across `src/handlers/`.
- **The thinking indicator is a static line** instead of preview text.
- **Status text for non-Bible MCP tools is a single generic line**, since the tool names it
  showed before meant nothing to a reader in a Bible study group.
- **Handler code was made consistent across all message types**, without a change in
  behaviour (`src/handlers/`, 10 files, 43 insertions and 52 deletions).

## [1.2.1] - 2026-02-16: The status line names the passage Lydia is looking up

### Changed
- **A Bible lookup shows the book and chapter it is fetching** instead of the generic MCP tool
  label, through a Bible-specific branch in `src/formatting.ts`.
- **The theological system prompt in `CLAUDE.md`** was refined across persona, formatting
  rules and citation guidelines.

## [1.2.0] - 2026-02-16: Bible verses are looked up, not recalled

### Added
- **Lydia quotes Schlachter 2000 from a database instead of from the model's memory.** A local
  MCP server, `bible_mcp/server.ts`, exposes a `bible_lookup` tool that resolves German book
  names and abbreviations and returns the verse text.
  - `bible_mcp/download.ts`: one-time download of roughly 31,000 verses from the bolls.life
    API into SQLite.
  - `bible_mcp/aliases.ts`: 275 German book-name aliases covering all 66 books, counted at
    this tag (for example "1Mo" for Genesis, "Ps" for Psalms).
- **A ready-made config entry** for the Bible server in `mcp-config.example.ts`. Setup is
  `bun run bible_mcp/download.ts` once, then adding the `"bible"` server to `mcp-config.ts`.

## [1.1.0] - 2026-02-16: Voice messages are transcribed on the machine, not at OpenAI

Voice transcription went to the OpenAI Whisper API, which meant audio from a Bible study group
left the machine. It is now transcribed locally by whisper.cpp, and the OpenAI dependency is
gone from `package.json`.

### Added
- **Audio no longer leaves the machine.** Transcription runs through local whisper.cpp
  (`whisper-cli`) with a German-tuned GGML model (`ggml-german-turbo-q5_0.bin`), fed by an
  ffmpeg pipeline that converts Telegram's OGG/Opus to 16 kHz mono WAV. Configured through
  `WHISPER_MODE`, `WHISPER_CLI_PATH` and `WHISPER_MODEL_PATH` in `src/config.ts`, which warns
  at startup if the binary or the model is missing.
- **A group member can send a voice message without replying to the bot.** The `/voice`
  command sets a one-shot trigger, so the next voice or audio message in that group is
  processed. The trigger is scoped per user and per chat, so two people using it at once do
  not interfere, and it covers voice messages, native audio and audio files sent as documents.
  `VOICE_TRIGGER_EXPIRY_MS` in `src/security.ts` gives it 5.5 minutes: 30 seconds of reaction
  time plus up to five minutes of recording.
- **Unconsumed voice triggers no longer accumulate in memory.** A cleanup pass in
  `src/security.ts` runs every 60 seconds and drops expired triggers.
- **A crafted `audio.file_name` cannot escape the temp directory.** The extension is stripped
  of non-alphanumeric characters before use.
- **Two concurrent voice messages cannot overwrite each other's temp file**, which now carries
  a `crypto.randomUUID()` component.

### Removed
- **The `openai` dependency**, and with it the OpenAI API key from secret redaction.

### Changed
- **Voice and audio handlers check the `/voice` trigger before the group mention filter.**
  `consumePendingVoiceTrigger()` runs ahead of the `shouldProcess` guard in
  `src/handlers/voice.ts`; in the other order the filter would return first and the trigger
  would not be reached in a group.
- **Error messages name `WHISPER_MODE`** where they named `OPENAI_API_KEY`.
- **`docs/datenschutz.md` records that voice data is processed locally** and no longer sent to
  OpenAI. The remaining OpenAI references were removed from the data processing
  documentation.
- **`README.md` and `AGENTS.md`** cover the `/voice` command, the whisper.cpp prerequisites
  and the corrected tech stack. `.env.example` gained the whisper options.

## [1.0.0] - 2026-02-15: Initial release

A security-hardened AI Bible study assistant for Telegram groups, built on
[linuz90/claude-telegram-bot](https://github.com/linuz90/claude-telegram-bot). The bot runs
Claude with `bypassPermissions`, which is a deliberate choice for mobile use and the reason
the security work below exists: the measures are guardrails around an intentionally
unrestricted agent, and `docs/security-limitations.md` says where they stop.

### Added
- **Security audit with 17 findings** (3 Critical, 5 High, 5 Medium, 4 Low). Twelve were
  fixed outright; five (C1, C2, C3, M3, M5) are documented in `docs/security-limitations.md`
  as accepted limitations, alongside two further limitations that carry no audit number.
- **Defense in depth across six layers**: user allowlist, rate limiting (token bucket), path
  validation with symlink resolution, command blocklist (fork bombs, disk destruction,
  privilege escalation, pipe-to-shell), the system prompt, and audit logging.
- **Prompt injection is treated as expected input**: the system prompt carries
  anti-injection rules, and untrusted documents are tagged before they reach the model.
- **What the bot did is reconstructable after the fact**: audit logging in JSON format, with
  automatic secret redaction.
- **A world-readable MCP config is refused**, not read: `mcp-config.ts` permissions are
  checked at startup.
- **A restart can only be triggered by a listed user**, checked against the same allowlist.
- **Downloaded media does not accumulate on disk**; temp files are cleaned up after use.
- **In a group, the bot stays quiet unless addressed**: it responds only to mentions and
  replies.
- **One group's conversation cannot leak into another's**: sessions are isolated per chat,
  with configurable limits.
- **Lydia answers as a Bible study companion**, through the theological system prompt in
  `CLAUDE.md`, with German bot messages throughout.
- **The legal disclosures a German-language group needs are shipped with the bot**: a GDPR
  privacy notice for Telegram groups (`docs/datenschutz.md`) and an EU AI Act transparency
  disclosure in the system prompt.
- **Where the guardrails stop is written down** in `docs/security-limitations.md`, with the
  accepted risks named.
- **Community files**: `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`.

### Based on
- [linuz90/claude-telegram-bot](https://github.com/linuz90/claude-telegram-bot) (MIT License)
- Core architecture: Grammy Telegram bot, Claude Agent SDK integration, streaming responses,
  multi-modal input (text, voice, photo, document, video), MCP support

[Unreleased]: https://github.com/fidpa/lydia-bible-bot/compare/v1.6.0...HEAD
[1.6.0]: https://github.com/fidpa/lydia-bible-bot/compare/v1.5.11...v1.6.0
[1.5.11]: https://github.com/fidpa/lydia-bible-bot/compare/v1.5.10...v1.5.11
[1.5.10]: https://github.com/fidpa/lydia-bible-bot/compare/v1.5.9...v1.5.10
[1.5.9]: https://github.com/fidpa/lydia-bible-bot/compare/v1.5.8...v1.5.9
[1.5.8]: https://github.com/fidpa/lydia-bible-bot/compare/v1.5.7...v1.5.8
[1.5.7]: https://github.com/fidpa/lydia-bible-bot/compare/v1.5.6...v1.5.7
[1.5.6]: https://github.com/fidpa/lydia-bible-bot/compare/v1.5.5...v1.5.6
[1.5.5]: https://github.com/fidpa/lydia-bible-bot/compare/v1.5.4...v1.5.5
[1.5.4]: https://github.com/fidpa/lydia-bible-bot/compare/v1.5.3...v1.5.4
[1.5.3]: https://github.com/fidpa/lydia-bible-bot/compare/v1.5.2...v1.5.3
[1.5.2]: https://github.com/fidpa/lydia-bible-bot/compare/v1.5.1...v1.5.2
[1.5.1]: https://github.com/fidpa/lydia-bible-bot/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/fidpa/lydia-bible-bot/compare/v1.4.1...v1.5.0
[1.4.1]: https://github.com/fidpa/lydia-bible-bot/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/fidpa/lydia-bible-bot/compare/v1.3.1...v1.4.0
[1.3.1]: https://github.com/fidpa/lydia-bible-bot/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/fidpa/lydia-bible-bot/compare/v1.2.4...v1.3.0
[1.2.4]: https://github.com/fidpa/lydia-bible-bot/compare/v1.2.3...v1.2.4
[1.2.3]: https://github.com/fidpa/lydia-bible-bot/compare/v1.2.2...v1.2.3
[1.2.2]: https://github.com/fidpa/lydia-bible-bot/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/fidpa/lydia-bible-bot/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/fidpa/lydia-bible-bot/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/fidpa/lydia-bible-bot/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/fidpa/lydia-bible-bot/releases/tag/v1.0.0
