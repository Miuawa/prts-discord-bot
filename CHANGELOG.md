# Changelog

## 0.3.2 (2026-12-18)

### Added
- Backend priority with fallback. `/prts` (and modules without their own setting) can use several
  backends in order: the Claude narrator, the local model, a hosted OpenAI-compatible API
  (`PRTS_REMOTE_BASE_URL`, `PRTS_REMOTE_MODEL`, `PRTS_REMOTE_API_KEY`) and the Anthropic API.
  The first available one answers; when a model call fails, the next one answers that same
  message and the failed one is skipped for `PRTS_ROUTE_RETRY` minutes (default 5). Set the
  order with `PRTS_BACKENDS=claude-code,local,api,anthropic` or in PRTS Control; `PRTS_BACKEND`
  still works as before. `/status` lists each backend in order with its state.
- PRTS Control has one **Model** row instead of separate Local model and Claude narrator rows,
  with **Backends...** to switch backends on and off and set their order (saved in
  `cache/models.json`, which the bot re-reads at its next message).
- PRTS Control has a **Settings...** button (also in the tray menu) with how PRTS addresses you
  and the **Look**: the PRTS theme or **System**, a plain Windows 11 style app (the desktop's own
  controls and dark or light mode, green / yellow / grey status dots).

### Changed
- An Anthropic backend without an API key is now skipped (with a note in `/status`) instead of
  failing each message.
- PRTS Control looks like PRTS (Linux and Windows alike): near-black panels, PRTS red like the
  bot's cards, amber for warnings and failures, a PRTS diamond on each row and in the tray icon
  (red = all running, amber = partly running or changing, grey = all off; it used to be green,
  yellow and red), section headings, status badges, a terminal-black log view, and a dark title
  bar on Windows. The header greets you with PRTS's own lines from the story, by name if you set
  one (`PRTS_CONTROL_NAME` or `settings.json`, see modules/control/README.md), and the Status
  report reads "Verified. All systems operational." when all is well.
- PRTS Control calls you "Doctor" by default. **Settings...** in the window (and in the tray menu) switches to the signed-in account's name or a name you type.
- PRTS Control's narrator terminal button moved into the Model row's Logs window (and stays in
  the tray menu).
- PRTS Control's "needs PyQt6" message names the Python that could not load it.

## 0.3.1 (2026-12-13)

### Added
- `/operator` has a **Skills** button: one skill per page with its icon, how it activates and
  recovers SP, SP cost and initial SP, duration and the effect, with buttons for Lv7 and
  Masteries 1 to 3 (Amiya's Guard and Medic form skills included). The card lists the skills too.
- Game art on the cards (Hierda OK'd it, 2026-12-07; pictures load from the Arknights Terra Wiki
  and the asset CDN): the PRTS logo in every card header, class icons and rarity stars as custom
  emoji, faction emblems on `/operator`, item icons on Materials, `/farm` and
  `/myrtle inventory`, story covers on new-story announcements, a welcome screen on your first
  `/help`, and a "Processing" card with the logo while `/prts` thinks. PRTS uploads its emoji to
  its own Discord application by itself (`PRTS_EMOJI=off` turns that off).
- README banner, social preview image, screenshots with art (`/operator`, `/enemy`,
  `/materials`), and pictures for the bot's avatar and profile banner (`assets/discord/`).
  The PRTS Control logo now ships with the repo.

### Fixed
- `/music`: PRTS joined the voice channel and stayed silent when YouTube refused a song for a
  moment (HTTP 403). A refused song is now asked for again, up to three tries, the last one
  through another YouTube player. A song that still fails says why on its panel and in the log.
  A YouTube connection that hangs is dropped after 5 seconds instead of 20.
- Windows: the daily story index refresh (`PRTS_STORY_REFRESH_CMD`) runs through `cmd.exe`, so
  `/story` picks up new stories there too (it needed a Linux shell).
- A story refresh that runs too long is now really stopped on Linux, not only its shell.

### For developers
- `bun run screenshots` works on Windows, and the tests no longer expect Unix file modes there.
- Release notes come from this file: pushing a `v*` tag creates the GitHub release from the
  version's section, and the run's summary has a short plain-text Ko-fi post
  (`bun run release-notes [--kofi | --draft | --check]`). CI checks that the version in
  `package.json` has a section here.
- Weekly update check: Dependabot looks at the dependencies and GitHub Actions every Monday and
  opens a pull request only when something is out of date (minor and patch updates grouped).
- Docs sync check: `bun run docs` compares the registered commands (`bun src/bot.ts --dry-run
  --json`) with the README, and with `--wiki` / `--sheet` the wiki Commands page and the test
  sheet. CI fails on README gaps and warns about the wiki.
- README screenshots of a few cards (`bun run screenshots`), drawn from real replies without any
  pictures.

## 0.3.0 (2026-12-01)

### Work in progress (not fully tested yet)
These are in the release and work in our own tests, but have not been tried out everywhere yet,
so details may still change:
- The terminal look (`/preferences terminal on: true`), marked "(WIP)" in Discord.
- Narrator failover (`PRTS_BACKEND=auto`): the automatic switch to the local model.
- `/clearance revoke`, `block`, `unblock` and `require`, and the cooldowns below level 4.
- The newest log features: `/log` recording commands and edits, sealed records and `/archive redact`.

### Removed
- `/clearance paired` (Hierda: not needed; pairing syncs by itself). A paired level already set
  stays in `access.json` (`clearance.pairedLevel`).
- The roleplay module (`/rp`, roleplay channels) is removed for a rework as a separate add-on;
  its last version is the git tag `roleplay-module-v1`. `/prts` still calls the bot owner Hierda.
  The roleplay kit backup stays: `linux/roleplay-kit-backup.sh` (and the `prts-rp-backup` timer),
  `windows/roleplay-kit-backup.ps1`.

### New
- `/help` in pages: an overview, then one page per group (Conversation, Utilities, Arknights
  records, Myrtle, Audio, Security clearance) with ◀ ▶ buttons, each with its own details menu;
  `command:` now suggests as you type, so /help is no longer limited to 25 commands.
- `/preferences terminal on: true|false` (work in progress): the terminal look is a personal choice, off by default
  (`PRTS_TERMINAL_STYLE=on` makes it the default). With it on, every command answers that person
  entirely as terminal text, like the PRTS terminal: each card becomes one monospace block (the
  command typed back, `> accessing <section>...`, title, text, `-- field --` sections), no pictures,
  and its links are listed under the block; `/music` and `/events announce` stay classic (they are
  shared in the channel, not terminal output); system lines are `> …` /
  `error: …`; plus the terminal touches (logs, archive, /status…).
- Terminal touches where a terminal makes sense (after the canon ama-10 terminal): `/status` as a
  system readout, `/roll dice` working as a log, `/recruit` tag scan, `/remind list` as a task queue,
  `/music history` as a numbered playback log, the narrator's permission prompt as an authorization
  request, and crash/timeout notices as `error:` lines. Logs: typed-out `/log start|end`, a live
  `> recording` line, sealed records (`> log found: ???`), redaction (`█████`), and an open-from-list
  menu in `/archive list`.
- The archive and `/log` use the terminal's wording (`> accessing prts archive...`,
  `> log found: 0003`, `> record 0003 // committed.`).
- `bun run replies`: a permanent before/after check of what ~20 commands answer (saved in
  `tests/replies/`, times normalised), so any change to a reply shows up as a diff.
- Code layout: `arkplus.ts`, `music.ts` and parts of `bot.ts` are split into smaller files
  (`src/plus/`, `src/music/`, `access.ts`, `media.ts`, `narrator-process.ts`). No behaviour change.
- `/events announce` bulletins read like the game's notices: "PRTS · Operation Notice" /
  "Recruitment Notice" with a `▌NOTICE │ OPERATION DEPLOYED` status line, and "PRTS · RIIC Alert"
  with `▌ALERT │ … CLOSING` for the final call.
- Real-time logging: "Log to PRTS" (right-click a message › Apps) commits the message to
  PRTS's archive ("Real-time logging activated. The previous statement has been committed to the
  database."); `/log start [name] | end | status` records a channel's conversation as one record
  (staff, announced in the channel; ends by itself after 2000 messages or 6 hours);
  `/archive list|view|rename|delete` browses them in pages, and records can be named. Logs look
  like the ama-10 terminal (monospace terminal lines).
- `/preferences codename set|clear|list` (was `/codename`): what PRTS calls someone in its answers ("Welcome home, Texas.").
  Names set here win; otherwise PRTS uses the roleplay kit's player table (RP_KIT_DIR) as before,
  and the bot owner is Hierda. Changing someone else's needs clearance 5.
- `/prts` and Ask PRTS replies lose the "PRTS · Terminal Interface" header (the footer already
  names PRTS); one the model writes itself is removed too.
- `/myrtle plans`: each planned operator shows its goal (promotion, level, skill level,
  masteries, modules) next to its current build, with reached goals ticked, in pages.
- `/myrtle pulls`: collaboration banners get their own group (and pity that resets each
  banner) instead of being counted as Standard; every kernel pool counts as Kernel.
- `/events announce`: headhunting cards show the banner art. A limited or collaboration banner
  with a single new 6★ also shows that operator in the corner, like event cards; standard and
  kernel banners show the art only.
- Local models can search the web (`PRTS_WEB_SEARCH=on`, `RP_WEB_SEARCH=on`): the
  OpenAI-compatible backend gives the model a `web_search` tool and runs the searches through
  Exa's free hosted search (no key, only the query is sent). A short neutral "router" call
  decides first whether a message needs the web (persona prompts kept small models from
  ever calling the tool), and the results go into the answer's prompt. Questions about events
  and banners also get the running and upcoming schedule from the EN game data. Links in the
  message (for example Ask PRTS on a message with a link) are opened and read.
  `/status` shows it; the log lists the queries. `/prts` answers that used it end with a small
  "Sources" line (up to three links; roleplay replies do not get one).
- Narrator failover (`PRTS_BACKEND=auto`): when the narrator stays connected but answers nothing
  for `PRTS_NARRATOR_WAIT` seconds (default 90, for example at its usage limit), the fallback
  model answers, and keeps answering for `PRTS_NARRATOR_RETRY` minutes (default 15). Any
  narrator reply ends it. `/status` shows when it is active.
- Security clearance (`src/clearance.ts`, `/clearance`): PRTS is open to everyone for the instant
  commands. Each function needs a clearance level from 0 to 9: music playback 2, the AI and
  roleplay 3, music stop/clear and the update channel 4 (or Manage Server in that server),
  roleplay settings 5, everything but the special permissions 8 (the Doctor's clearance in the
  game), the bot owner 9 (Hierda, PRTS's "special permissions level"; 10 Priestess, PRTS's creator, is shown with its
  own functions but held by nobody; the narrator's permission prompts and `/clearance require` always stay at 9). Users in
  `access.json` start at 3, `RP_OWNER_IDS` at 5, `PRTS_OWNER_ID` at 8, so nobody loses access.
  `/clearance view|levels|grant|revoke|block|unblock|list|require`; records in `access.json` under
  its `clearance` key (an old `clearance.json` is merged in once, with backups), every change logged in `logs/clearance.log`. Cooldowns below level 4.
  Refusals in PRTS's voice ("Insufficient permissions.", "Request limit reached.").
- `/events announce`: bulletins are now one card per event or banner, with the type, dates, free
  and featured operators or the 6★ and 5★ rate-ups, the official intro, the banner art and a wiki
  link, plus a final notice a day before the end. `preview:True` shows one; the setting card lists
  what gets posted.
- One copy at a time, across devices (`src/instance.ts`). A pinned Terminal Registry message in
  the owner's DMs says "PRTS is running on *device*". A copy started on another device asks
  there (Run on B / Keep on A, owner only) instead of answering every command twice;
  `--takeover`, `takeover-bot.bat`, `takeover.sh` or PRTS Control switch without asking. Exit
  code 4 = runs on another device (no restart). Settings: `PRTS_DUPLICATE`,
  `PRTS_INSTANCE_NAME`, `PRTS_INSTANCE_CHANNEL`, `PRTS_OWNER_ID`. `/status` shows the device.
- PRTS Control for Windows: the same app as on Linux (one shared `modules/control/prts_control.py`,
  same window, tray, menu and log viewer), driving the `windows\` scripts. Both get a Terminal
  registry row with Take over. Windows backups: `windows\backup.ps1` and the Nightly box
  (scheduled task "PRTS bot backup").
- PRTS Control on Windows has every Linux feature: the Local model row starts llama-server
  (`windows\start-llama.ps1` / `stop-llama.ps1`, same `LLAMA_*` settings as Linux), the narrator
  has Logs (`logs\narrator.log` plus its helpers), the Nightly backup task runs hidden and
  catches up after the PC was off (`backup.ps1 -Install` / `-Uninstall`), the task state is read
  in any Windows language, and the logo becomes the shortcut and taskbar icon.
- Clean-up (`src/inbox.ts`, `src/logs.ts`): attachments in `inbox/` are deleted 10 minutes after
  the reply (Claude or local model) and after `PRTS_INBOX_KEEP_MINUTES` (default 60) at the
  latest; saved chats in `logs/chat-logs/` after `PRTS_CHAT_LOGS_KEEP_DAYS` (default 90); logs over
  5 MB are trimmed, and on Windows `bot.log` / `llama.log` rotate at 10 MB. The bot's per-chat
  reply times are dropped after a day instead of kept forever.
- PRTS Control: a Clean-up row with two dropdowns (attachments: 1 hour / 1 day / 1 week / Keep
  all; saved chats: 30 / 90 days / 1 year / Keep all) and **Custom...** for any value: the wait
  after a reply, the longest an attachment stays, saved chat days, the log size limit and how
  often the clean-up runs. Saved in `cache/cleanup.json` and read at every run (no restart);
  `.env` settings `PRTS_INBOX_AFTER_REPLY_MINUTES`, `PRTS_INBOX_KEEP_MINUTES`,
  `PRTS_CHAT_LOGS_KEEP_DAYS`, `PRTS_LOG_MAX_MB`, `PRTS_CLEANUP_EVERY_MINUTES` win. `--status`
  shows them.

### Security
- Login watch: a DM alert when the token logs in somewhere PRTS didn't start.
- Double answers from an old copy (Discord 40060) trigger an "Unregistered terminal" DM.
- Secrets are redacted from every log line (token, bridge key, `*_KEY`/`*_TOKEN`/`*_SECRET`
  settings, anything shaped like a bot token).
- The bridge refuses browser requests (`Origin` header) and logs refused connections.
- `windows\stop-bot.bat` stops the bot cleanly through the bridge (`POST /shutdown` with the key)
  before force-stopping it.
- The narrator's permission prompts (Allow / Deny, and "yes <code>" replies) only go to and work
  for the bot owner (clearance 9), no longer everyone in `access.json`.
- `/status` shows the device name only from clearance 3.

## 0.2.3 (2026-11-28)

### New
- Nightly backups: `linux/backup.sh` with `prts-backup.timer` (03:30) saves `.env`, `cache/` and the
  Discord state folder to `~/PRTS-backups/bot/` (private, newest 7 kept, optional gpg encryption).
  `linux/install.sh` installs the units; PRTS Control shows the last backup and has Back up now.
- Optional Docker setup (`Dockerfile`, `compose.yaml`, `docs/docker.md`): non-root, read-only,
  no capabilities, no secrets in the image, bridge published on 127.0.0.1 only. systemd stays
  the default. `PRTS_BRIDGE_HOST` sets the bridge address (Docker only).

### Security
- The bridge key is compared in constant time.

## 0.2.2 (2026-11-28)

### Changed
- `src/ark.ts` (about 2,900 lines) is split into one file per command under `src/ark/` (`roll`, `operator`,
  `tier`, `farm`, `recruit`, `wiki`, `story`, `base`, `skin`, `myrtle`, `help`), plus shared `definitions`,
  `data`, `sheets`, `helpers` and `autocomplete`. `src/ark.ts` routes commands, buttons and menus to them.
  No change in behaviour: every command, card, button and /help entry is the same.

## 0.2.1 (2026-11-28)

### Security
- Replies can no longer ping `@everyone`, `@here` or roles, whatever text they echo.
- `/music` refuses links to the local machine or private network addresses.

### Changed
- `/compare` has Operator 1 | Compare | Operator 2 tabs; `/roll` explains only the notation a roll
  uses, and `/roll coin` takes `heads:` for a weighted coin.
- Shared URLs and helpers live in `src/common.ts`; `PRTS_GAMEDATA_URL` can point at a mirror.
- GitHub: README badges, issue and pull request templates, `SECURITY.md`.

## 0.2.0 (2026-11-28)

A big readability and PRTS-styling update, a new `/enemy` command, and fewer commands overall.

### New
- `/enemy`: an enemy's handbook entry from the EN game data: class, type, stats with the stronger
  stage levels, abilities, immunities, the portrait from its wiki page (hand-checked where the wiki
  is ambiguous), and buttons to switch between variants ('Emperor's Blade', Pursuer, Halberd Breaker).
- `/stage` lists the stage's enemies; `/tier operator:` shows the sheet's written assessment and
  rating history; `/myrtle showcase` previews grids and tier lists.
- Page buttons (◀ 1/N ▶) for long replies: `/tier`, `/myrtle inventory`, `/music queue`, `/music list`.
- `/prts` answers in the in-game PRTS voice, with greetings and a self-verification `/status`.

### One PRTS look
- Every reply is a card with a "PRTS · <module>" header, PRTS red, and the PRTS footer; amber only
  for warnings. No narrow three-column fields anywhere.
- `/operator` is a compact wiki-style profile (class, trait, summons, how to get, tier, alternates)
  with buttons: Modules (one module per page, plain-word effects, community review), Outfits,
  Base skills, Materials, and link buttons.
- `/compare` has Operator 1 | Compare | Operator 2 tabs with tier, modules and verdicts;
  `/materials` switches goals with buttons; `/skin` has an outfit menu; `/help` has a command menu.
- `/base`, `/wiki`, `/status`, `/remind` and the `/rp` cards read in plain words.

### Changed
- `/recruit` takes one comma-separated tags option with autocomplete; `/roll` explains its dice
  notation, takes a reason, and the coin can be weighted.
- `/events` splits 6★ and 5★ rate-ups for every banner type; `/farm` names new material families
  from the sheet itself.
- Roleplay: each channel has its own session; turn reminders ping only players who wrote there;
  someone with no character gets a "join or OOC" card instead of a stuck wait.
- Fewer commands: `/coin` and `/choose` are `/roll coin|choose`, `/module` is a button on
  `/operator`, `/links` is `/help command: links`, `/voice` is `/music voice`, `/myrtle enemies` is a
  line in `/myrtle profile`, `/rp status` is part of `/rp channels`.
- Automatic posts: `/events announce` picks a channel for new stories, events and banners;
  `/story` autocompletes and shows who speaks; optional daily story index refresh.

### Fixed
- `/stage` showed raw IDs for operator rewards; `/compare` showed raw branch IDs; 3★ operators had
  no art; `/myrtle enemies` crashed on unnamed enemies; `/base` team lists swallowed workers.

### For developers
- `src/theme.ts` (shared look), `src/pages.ts` (page buttons), `src/equip.ts` and `src/enemy.ts`
  (game data parsing); `tests/help.test.ts` fails when a command is missing from `/help`.

## 0.1.0 (unreleased)

First public version.

- Standalone Discord bot (`src/bot.ts`) with instant Arknights commands: `/operator`, `/tier`,
  `/module`, `/farm`, `/recruit`, `/base`, `/skin`, `/events`, `/stage`, `/compare`,
  `/materials`, `/myrtle`, `/wiki`, `/story`, `/links`, `/help`, dice (`/roll`, `/coin`,
  `/choose`) and reminders (`/remind`).
- Voice-channel music player (`/music`, with lyrics) and operator voice lines (`/voice`).
- `/prts` and the "Ask PRTS" message command, with pairing and allowlist access control from
  Anthropic's Claude Code Discord plugin.
- AI backends: `claude-code` (a Claude Code session through the MCP bridge, `src/server.ts`),
  `anthropic` (Messages API, official SDK), `openai-compatible` (llama.cpp, Ollama, LM Studio,
  OpenRouter, OpenAI, ...) and `auto`. API models also get image attachments (vision),
  falling back to text when a model has no vision.
- Add-on modules (`src/modules.ts`, `PRTS_MODULES`), with the roleplay module in
  `modules/roleplay/`: `/rp`, roleplay channels, away mode, turn reminders, a narrator kit,
  and its own AI settings (`RP_*`).
- PRTS Control (`modules/control/`), a Linux tray app to start, stop and autostart the PRTS
  services, with a configurable service list.
- systemd user units for Linux (`linux/`) and launch scripts for Windows (`windows/`).
- `bun src/bot.ts --dry-run` and `--help`; offline tests (`bun test`); CI with type check,
  format check, tests and dry runs.
