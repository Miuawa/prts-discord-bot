<div align="center">

<img src="docs/banner.png" alt="PRTS: Primitive Rhodes Island Terminal Service" width="100%">

# PRTS

**Primitive Rhodes Island Terminal Service, as a Discord bot**

An unofficial, Arknights-themed bot for your server: operator cards, tier list, farming,
recruitment, music and more, plus a PRTS you can talk to, answered by the AI of your choice.

[![CI](https://github.com/Miuawa/prts-discord-bot/actions/workflows/ci.yml/badge.svg)](https://github.com/Miuawa/prts-discord-bot/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Miuawa/prts-discord-bot?include_prereleases&sort=semver)](https://github.com/Miuawa/prts-discord-bot/releases)
[![License](https://img.shields.io/github/license/Miuawa/prts-discord-bot)](LICENSE)
![Bun](https://img.shields.io/badge/runtime-Bun-black?logo=bun)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
[![Wiki](https://img.shields.io/badge/docs-wiki-e0383e)](https://github.com/Miuawa/prts-discord-bot/wiki)

[Features](#features) · [Commands](#commands) · [Getting started](#getting-started) ·
[Running PRTS](#running-prts) · [Configuration](#configuration) · [Troubleshooting](#troubleshooting) ·
[Support](#support) · [Credits](#credits)

</div>

> [!NOTE]
> **Unofficial fan project.** Not affiliated with, endorsed by or sponsored by Anthropic,
> Discord, Hypergryph, Studio Montagne or Yostar. Arknights art in this repository (the PRTS
> logo and Rhodes Island emblem in the banner and bot pictures, and game art in the screenshots)
> belongs to Hypergryph and Yostar and is used for this non-commercial fan project. Card pictures
> and game data are loaded at runtime from the Arknights Terra Wiki and public community mirrors;
> no story text is included. See [NOTICE](NOTICE).

**New here?** The [Wiki](https://github.com/Miuawa/prts-discord-bot/wiki) is the guided tour:
[Installation](https://github.com/Miuawa/prts-discord-bot/wiki/Installation),
[Configuration](https://github.com/Miuawa/prts-discord-bot/wiki/Configuration),
[Commands](https://github.com/Miuawa/prts-discord-bot/wiki/Commands),
[Security clearance](https://github.com/Miuawa/prts-discord-bot/wiki/Security-Clearance),
[Modules](https://github.com/Miuawa/prts-discord-bot/wiki/Modules),
[Troubleshooting](https://github.com/Miuawa/prts-discord-bot/wiki/Troubleshooting) and
[FAQ](https://github.com/Miuawa/prts-discord-bot/wiki/FAQ). This README is the full reference.

## Features

- **Arknights tools, no AI needed.** Every answer is a compact PRTS card with buttons for the
  details: an operator card opens its skills, modules, outfits, base skills and materials, and long
  lists get page buttons. Names autocomplete as you type.
- **Talk to PRTS.** `/prts` and the "Ask PRTS" message command go to the AI you pick: a
  [Claude Code](https://code.claude.com) session on your PC (with a Claude Pro/Max plan), the
  Anthropic API, or any OpenAI-compatible model, including one you run yourself. Local models
  can search the web and read links (`PRTS_WEB_SEARCH=on`). Line up several in priority order
  (`PRTS_BACKENDS`, or PRTS Control's Model row): when one is down or fails, the next answers.
- **Music and voice lines.** `/music` plays local files, uploads, anything `yt-dlp` plays, with
  lyrics; `/music voice` plays official operator voice lines.
- **Real-time logging.** "Log to PRTS" saves one message, `/log` records a whole conversation,
  and `/archive` lets you browse, rename, seal and redact the records.
- **Security clearance.** Everyone can use the instant commands; the AI, music and settings
  need a clearance level from 0 to 9, managed from Discord with `/clearance`.
- **Yours to shape.** `/preferences` sets what PRTS calls you ("Welcome home, Texas.") and an
  optional terminal look *(work in progress)*. Extra features come as optional [modules](#modules).
- **Runs where you are.** Linux (systemd user units, or [Docker](docs/docker.md)) and Windows
  (batch/PowerShell launchers). Install it on several devices: only one runs at a time, and
  PRTS asks you in Discord which one ([One copy at a time](#one-copy-at-a-time)).
- **PRTS Control.** A tray app for Windows and Linux: start and stop the bot and its AI,
  choose and order the AI backends, live logs, backups, clean-up and switching devices, in the
  PRTS look or as a plain Windows 11 app. See [PRTS Control](#prts-control).

## Screenshots

<table>
<tr>
<td width="50%"><img src="docs/screenshots/operator.png" alt="/operator: Hoshiguma's card with class icon, skills, modules, art and buttons"></td>
<td width="50%"><img src="docs/screenshots/enemy.png" alt="/enemy: Patriot's handbook entry with stats, abilities and portrait"></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/materials.png" alt="/materials: Exusiai's materials by tier, with item icons"></td>
<td width="50%"><img src="docs/screenshots/events.png" alt="/events schedule: running and upcoming events and headhunting banners"></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/help.png" alt="/help: the function list, grouped like the commands below"></td>
<td width="50%"><img src="docs/screenshots/recruit.png" alt="/recruit: recruitment tag analysis for Top Operator and Healing"></td>
</tr>
</table>

<sub>Real replies, drawn by <code>bun run screenshots</code> (no Discord needed). Game art © Hypergryph/Yostar.</sub>

<table>
<tr>
<td width="50%"><img src="docs/screenshots/control-prts.png" alt="PRTS Control in the PRTS look: Model, Discord bot, terminal registry, backups and clean-up rows with red diamonds"></td>
<td width="50%"><img src="docs/screenshots/control-system.png" alt="PRTS Control in the System look: the same window as a plain Windows 11 app with green status dots"></td>
</tr>
</table>

<sub>[PRTS Control](#prts-control), the desktop app, in its two looks: PRTS and System.</sub>

## Commands

Grouped like `/help` in Discord. Most commands take `private: True` so only you see the reply.
The [Commands](https://github.com/Miuawa/prts-discord-bot/wiki/Commands) wiki page has every
option and example.

**Conversation (AI)** *(clearance 3)*

| Command | What it does |
|---|---|
| `/prts message:` | Talk to PRTS: lore, game help, research, or just chat |
| Ask PRTS | Right-click a message › Apps: PRTS answers about that message |

**Arknights records**

| Command | What it does |
|---|---|
| `/operator` | Operator card: class, faction, tier, skills, modules, outfits, base skills, materials, links |
| `/skin` | Operator outfits: art, artist, how to get, animated/chibi |
| `/tier` | AK Tier List by tier, class or operator |
| `/farm` | Best stages to farm a material |
| `/recruit` | Recruitment tag calculator |
| `/base` | Base (RIIC) skills and team combos |
| `/materials` | What an operator needs to be raised |
| `/compare` | Two operators side by side |
| `/stage` | Stage cost, recommended level and drops |
| `/enemy` | An enemy's stats, abilities and handbook entry |
| `/events schedule` · `announce` | Current and upcoming events and banners, and automatic bulletins in a channel |
| `/wiki` | Search the Arknights Terra Wiki |
| `/story` | Find a story chapter and link it in Timo's story reader |
| `/help command: links` | Useful Arknights sites and the community sheets PRTS uses |

**Myrtle**

| Command | What it does |
|---|---|
| `/myrtle` | myrtle.moe player profiles, rosters, pulls, inventory, lookback, showcase, plans, leaderboard; `link` your account |

**Utilities**

| Command | What it does |
|---|---|
| `/roll dice` · `coin` · `choose` | Dice (`2d6+3`, `4d6kh3`, `d%`), coin toss, or let PRTS choose |
| `/remind add` · `list` · `cancel` | Reminders in the channel or by DM |
| Log to PRTS · `/log` · `/archive` | Real-time logging: save messages and conversations, browse the records |
| `/preferences codename` · `terminal` | Your codename, and how PRTS looks to you |
| `/status` | Is the narrative core online? |
| `/help` | The guide, one page per group, with a details menu |

**Audio**

| Command | What it does |
|---|---|
| `/music` | Music player in your voice channel: play, search, radio, queue, lyrics and more |
| `/music voice` | Play an operator's voice line in voice chat |

**Security clearance**

| Command | What it does |
|---|---|
| `/clearance` | Your level, and the staff tools: grant, revoke, block, list, require |

## Getting started

### Requirements

- [Bun](https://bun.sh) 1.1 or newer.
- A Discord application with a bot user.
- One AI, for `/prts` (and modules that use AI):
  - `claude-code`: the [Claude Code CLI](https://code.claude.com/docs/en/quickstart), signed in
    with a Claude Pro/Max plan. Usage counts against that plan.
  - `anthropic`: an Anthropic API key.
  - `openai-compatible`: a local server ([llama.cpp](https://github.com/ggml-org/llama.cpp),
    Ollama, LM Studio, ...) or a cloud API key.
- For music and attachments: `ffmpeg`/`ffprobe`; for links: `yt-dlp`.
- For the Linux narrator service: `tmux`.

### Quick start

```bash
git clone https://github.com/Miuawa/prts-discord-bot.git prts-bot && cd prts-bot
cp .env.example .env                       # edit settings (see Configuration)
bun install
bun src/bot.ts --dry-run                   # checks the setup without a token
```

Then follow the four steps below (Discord app, token, people, AI) and start the bot with
`bun src/bot.ts`, or use the [Linux](#linux-systemd-user-services) or [Windows](#windows) launchers.

### 1. Create the Discord app

1. <https://discord.com/developers/applications> → **New Application**.
2. **Bot** → **Reset Token**, copy it. Under **Privileged Gateway Intents**, turn on
   **Message Content Intent**.
3. **Installation** → tick **Guild Install** (scopes `bot`, `applications.commands`) and,
   if you want the commands in DMs and other servers, **User Install** (`applications.commands`).
   Bot permissions: View Channels, Send Messages, Send Messages in Threads, Embed Links,
   Attach Files, Read Message History, Add Reactions, Connect, Speak.
4. Open the install link and add the bot to your server (and "Add to My Apps" for user installs).

### 2. Store the token

Put it in `~/.claude/channels/discord/.env` (outside this folder, so a Claude Code narrator
working here can't read it), with `chmod 600`:

```
DISCORD_BOT_TOKEN=your-token
```

The official Claude Code Discord plugin's `/discord:configure <token>` writes the same file.
`DISCORD_BOT_TOKEN` in the repo `.env` or the real environment also works.

### 3. Allow people

Everyone can use the instant commands. The AI (`/prts`, "Ask PRTS", chatting by message)
needs security clearance 3, which users in `allowFrom` of `~/.claude/channels/discord/access.json`
have (see [Security clearance](#security-clearance)). The file format is the one of Anthropic's
Discord plugin, so its `/discord:access` skill can manage it (install with
`/plugin install discord@claude-plugins-official` in Claude Code):

1. DM the bot; it answers with a pairing code. In Claude Code run `/discord:access pair <code>`.
2. `/discord:access allow <user-id>` for each friend, `/discord:access policy allowlist`.
3. Optional: `/discord:access group add <channel-id>` so the bot hears @mentions in a channel.

Or write the file yourself:

```json
{ "dmPolicy": "allowlist", "allowFrom": ["<your-user-id>"], "groups": {}, "pending": {} }
```

(Turn on Discord's Developer Mode to copy IDs.)

### 4. Choose the AI for `/prts`

**Claude Code (subscription)**: `PRTS_BACKEND=claude-code` (the default). Start Claude Code
**in the repo root** with `PRTS_LAUNCHER=1` and the development channel flag, so it loads
`src/server.ts` from [`.mcp.json`](.mcp.json):

```bash
PRTS_LAUNCHER=1 claude --model sonnet --dangerously-load-development-channels server:discord
```

Every time it starts, Claude Code asks you to confirm "Loading development channels":
choose **"I am using this for local development"** (one keypress). The launchers below start
it the same way; on Linux, answer the prompt in the tmux session
(`tmux attach -t prts-narrator`). Until you confirm, the narrator is not connected; with
a fallback backend answers meanwhile. Run `claude` once in the folder first to sign
in, trust the folder and enable the `discord` MCP server (see [Troubleshooting](#troubleshooting)).

**Anthropic API**:

```ini
PRTS_BACKEND=anthropic
ANTHROPIC_API_KEY=sk-ant-...      # better in ~/.claude/channels/discord/.env
PRTS_MODEL=claude-sonnet-5-5        # default; claude-opus-5-5 is stronger, claude-haiku-5-5 cheaper
```

**Your own model or another API** (llama.cpp, Ollama, LM Studio, OpenRouter, OpenAI, ...):

```ini
PRTS_BACKEND=openai-compatible
PRTS_BASE_URL=http://127.0.0.1:8081/v1   # Ollama: :11434/v1, LM Studio: :1234/v1
PRTS_MODEL=<model id>
#PRTS_API_KEY=<key, for cloud APIs>
```

**Several, with fallback**: list them in priority order. The first one that is available
answers; when a model call fails, the next one answers that same message, and the failed one is
skipped for `PRTS_ROUTE_RETRY` minutes (default 5). `api` is a hosted OpenAI-compatible service
next to your local model:

```ini
PRTS_BACKENDS=claude-code,local,api,anthropic
PRTS_REMOTE_BASE_URL=https://openrouter.ai/api/v1   # the "api" backend
PRTS_REMOTE_MODEL=<model id>
PRTS_REMOTE_API_KEY=<key>
```

PRTS Control's **Model** row sets the same list with a window (**Backends...**, saved in
`cache/models.json`, which the bot re-reads at its next message). `/status` shows each backend
in order with its state.

The instant commands always answer. When no backend can answer (for example only the Claude
Code narrator is chosen and it isn't running), AI requests get an "offline" notice.

## Security clearance

Every Discord user has a clearance level from 0 to 9, and each function needs one
(`src/clearance.ts`). Below it, PRTS answers "Insufficient permissions." with the level needed.
Level 8 is the Doctor's clearance in the game (Prologue). Above it, PRTS keeps a "special
permissions level" that not even the Doctor has (Vigilo); here that is 9, the bot owner, titled
Hierda (Priestess called her "the second being from this civilization to interact with me", 15-12).
Level 10 is Priestess, PRTS's creator: shown in `/clearance levels`, held by nobody, never granted.

| Level | Title | Unlocks (defaults) |
|---|---|---|
| 0 | Revoked | The block list: every command is refused, messages are ignored |
| 1 | Guest | Everyone: reference commands, `/remind`, `/help`, `/status`, music views (queue, history, lyrics) |
| 2 | Operator | Music playback and controls, `/music voice` |
| 3 | Senior Operator | The AI (`/prts`, "Ask PRTS", chat and DMs) and add-on module commands |
| 4 | Staff | Stop or clear the music, the `/events announce` channel, `/clearance` view others, list, block |
| 5 | Senior Staff | Add-on module settings, grant and revoke |
| 6 | Officer | Grant up to 5 |
| 7 | Elite Operator | Grant up to 6 |
| 8 | Doctor | Everything except the special permissions, no cooldowns. For trusted friends |
| 9 | Hierda | The bot owner (the Discord application owner), with the special permissions: the narrator's permission prompts (Allow / Deny, which let the AI act on the PC running PRTS), and `/clearance require`. These always stay at 9 |

<details>
<summary><b>Where levels come from, cooldowns and records</b></summary>

Where a level comes from, first match wins: the application owner (9), a record made with
`/clearance`, `PRTS_OWNER_ID` (8), `RP_OWNER_IDS` (5), `allowFrom` in `access.json` (3), everyone
else (1). So paired users keep what they had, and pairing still gives new users level 3.
The level paired users get can be raised by hand with `"pairedLevel": 8` in the `clearance`
section of `access.json` (for example 8, Doctor, when they are all trusted friends).
Members with Manage Server count as staff (4) for music stop/clear and the update channel in
their own server. Opted-in channels (`groups` in `access.json`) keep their own rule for who may talk.

- `/clearance grant|revoke` (level 5+) and `block|unblock` (level 4+) change people below your own
  level, to a level below your own. `/clearance require` (owner only) changes the level a function
  needs; the special permissions always stay at 9.
- Records are kept in `access.json` itself, under its `clearance` key (an older separate
  `clearance.json` is merged in once at start-up, with `.bak-<date>` copies of both); every change is
  logged with who made it in `logs/clearance.log`. With `DISCORD_ACCESS_MODE=static` they are read-only.
- Levels below 4 have cooldowns: instant commands 12 per 30 s, music 8 per 20 s, the AI once per
  5 s and 40 per hour, add-on modules 10 per minute and 120 per hour (the `roleplay` limit key).
  The `clearance` key in `access.json` can override them (`"limits"`, `"exemptLevel"`) and the
  level everyone starts at (`"defaultLevel"`, 1 to 3).
- `dmPolicy: "disabled"` in `access.json` still closes PRTS to everyone but the owner.

</details>

## Running PRTS

### Linux (systemd user services)

```bash
linux/install.sh                        # renders the units into ~/.config/systemd/user, creates .env
systemctl --user enable --now prts-bot.service
systemctl --user enable --now prts-backup.timer    # nightly backup of settings and saved data
# Only when the Claude narrator is one of your backends:
systemctl --user enable --now prts-narrator.service           # Claude Code narrator in tmux
systemctl --user enable --now prts-narrator-restart.timer     # fresh narrator session at 05:00 (confirm its prompt)
# Only for a local model on llama.cpp:
systemctl --user enable --now llama-server.service
loginctl enable-linger "$USER"          # optional: keep running while logged out
```

- `linux/install.sh --no-narrator --no-llama` installs only what an API-only setup needs.
  For a local model, keep the llama unit: it replaces the `llama-server.service` some
  llama.cpp packages ship, which starts without a model on another port. Set `LLAMA_MODEL`
  (and `LLAMA_HOST`, `LLAMA_PORT`) in `.env` first.
  Units of enabled modules (`modules/<name>/linux/systemd/`) are installed too.
- To switch services on and off from the desktop, install [PRTS Control](#prts-control).
- Watch the narrator: `tmux attach -t prts-narrator` (detach with `Ctrl-b d`).
- Logs: `journalctl --user -u prts-bot -f`, `logs/narrator.log`.
- `linux/restart-bot.sh` restarts only the bot; `linux/restart-narrator.sh` saves the chat
  to `logs/` and starts a fresh narrator session.
- Re-run `linux/install.sh` after moving the folder or changing `PRTS_MODULES`.

### Docker (optional)

Prefer containers? [docs/docker.md](docs/docker.md) runs the bot in Docker instead (the
narrator and any local model stay on the host).

### Windows

> [!NOTE]
> Windows support is newer than Linux: the bot and PRTS Control run on Windows 11, but not every
> script has been tried there yet. Reports and fixes are welcome.

- `windows\start-bot.bat` runs the bot in a restart loop (log in `logs\bot.log`). That's all an
  API-only setup needs.
- `windows\start-narrator.bat` (for `claude-code`) starts the bot hidden in the background,
  then the Claude Code narrator in its window.
- `windows\stop-bot.bat`, `windows\stop-narrator.bat` stop them. `stop-bot.bat` asks the bot to
  shut down cleanly first, so another device can take over at once.
- `windows\takeover-bot.bat` starts PRTS here even if another device runs it (that one hands over).
- PRTS Control for Windows (tray app): see [PRTS Control](#prts-control).
- `powershell -File windows\register-tasks.ps1` registers the narrator watchdog (every 5 min)
  and a fresh narrator session at 05:00.
- After every narrator start (including the watchdog and the 05:00 restart), confirm Claude
  Code's "Loading development channels" prompt in the narrator window.

### PRTS Control

A tray icon and window (Python with PyQt6, Linux and Windows) for everything above without a
terminal. Click the tray icon to open the window; right-click it for a quick menu.

```bash
modules/control/linux/install.sh          # Linux: app menu entry + start at login (needs python-pyqt6)
```

```powershell
powershell -ExecutionPolicy Bypass -File modules\control\windows\install.ps1   # Windows: Start menu + start at login
```

- **Model**: one row for every AI backend. **Backends...** switches on the Claude narrator, the
  local model, a hosted OpenAI-compatible API and the Anthropic API, and sets their order; the
  bot uses the first that is available and falls back down the list (saved in
  `cache/models.json`, picked up at the next message, keys stay in `.env`). Start / Stop and
  Start on login act on the backends that run on this computer, and the row's **Logs** window
  has the narrator's terminal.
- **Discord bot**: Start / Stop (it asks first), Start on login, live **Logs**.
- **Terminal registry**: which device runs PRTS, with **Take over** ([One copy at a time](#one-copy-at-a-time)).
- **Backups** and **Clean-up**: see [Backups](#backups) and [Clean-up](#clean-up).
- **Settings...**: how PRTS addresses you (Doctor by default, your account name, or a name you
  type) and the **Look**: PRTS (near-black, PRTS red, the diamond from PRTS's mainframe) or
  **System** (your desktop's own controls, light or dark mode and accent colour, green / yellow /
  grey status dots).
- Logs open in a live view with a level filter, text filter, Pause and Copy all.

<table>
<tr>
<td width="62%"><img src="docs/screenshots/control-prts-backends.png" alt="The Backends window: Claude narrator, Local model and Hosted API switched on in that order, Anthropic API off"></td>
<td width="38%"><img src="docs/screenshots/control-system-settings.png" alt="The Settings window in the System look: name choices and the PRTS or System look"></td>
</tr>
</table>

Pick the services it shows in `services.json` (details, Windows differences and the logo:
[modules/control/README.md](modules/control/README.md)).

### Backups

`prts-backup.timer` runs `linux/backup.sh` every night at 03:30 (or at the next login if the PC
was off). It saves what isn't in git: `.env`, `cache/` (reminders, music history, saved links,
codenames, archive records, announce channels) and the Discord state folder (token,
`access.json`, `bridge.key`), plus PRTS Control's service list. Game data caches and Discord
attachments are left out because they download again.

<details>
<summary><b>Backup settings and restoring</b></summary>

- Backups go to `~/PRTS-backups/bot/` and the newest 7 are kept. They contain your token, so the
  folder is mode 700 and each file 600; keep them off shared or synced drives. Settings in `.env`:
  `PRTS_BACKUP_DIR`, `PRTS_BACKUP_KEEP`, `PRTS_BACKUP_EXTRA` (more paths) and
  `PRTS_BACKUP_GPG_RECIPIENT` (encrypt every backup to one of your gpg keys).
- Back up now: `systemctl --user start prts-backup.service` (or **Back up now** in PRTS Control,
  which also shows the last result). List: `linux/backup.sh --list`.
- Restore: stop the bot, extract over the same paths, start it again:

  ```bash
  systemctl --user stop prts-bot.service
  tar --zstd -xpf ~/PRTS-backups/bot/prts-bot-<date>.tar.zst -C /
  systemctl --user start prts-bot.service
  ```

  For an encrypted one: `gpg -d <file>.tar.zst.gpg | tar --zstd -xpf - -C /`.

</details>

### One copy at a time

Two copies logged in with the same token would both answer every command (double replies,
buttons that stop working). So PRTS keeps a pinned **Terminal Registry** message in the bot
owner's DMs: "PRTS is running on *device name*", updated every minute. You can install PRTS on
as many devices as you like (a desktop, a laptop, a server); only one runs at a time.

<details>
<summary><b>Switching devices, takeover and settings</b></summary>

- **Start it on a second device** while another runs it, and the new copy does not connect.
  It posts a card in the same DM: "PRTS is running on **A**, and **B** is starting it too",
  with **Run on B** and **Keep on A**. Only the bot owner can press them. Run on B makes A
  hand over and stop; Keep on A makes B give up. No answer in 10 minutes = B gives up.
- **Switch without asking**: `windows\takeover-bot.bat`, `linux/takeover.sh`,
  `bun src/bot.ts --takeover`, or PRTS Control's **Take over**. The running device hands over
  at its next check-in (within a minute).
- **A device that stopped** (clean stop, crash, power cut, no network) frees the registry: at
  once after a clean stop, after 3 minutes without check-ins otherwise.
- A copy that gives up or hands over exits with **code 4**, and the launchers (systemd,
  `start-bot.bat`) do not restart it.
- `PRTS_DUPLICATE=ask` (default) / `takeover` / `refuse`, `PRTS_INSTANCE_NAME` (the device
  name shown, default the computer name), `PRTS_INSTANCE_CHANNEL` (keep the registry in a
  channel instead of DMs), `PRTS_OWNER_ID` (another user who may press the buttons). See
  `.env.example`.
- Older PRTS versions don't check in. If one still runs somewhere, two copies answer the same
  command and PRTS DMs you "Unregistered terminal detected".

</details>

### Clean-up

PRTS doesn't let files pile up. Choose the times in PRTS Control's **Clean-up** row: two
dropdowns for the usual choices, and **Custom...** to type any value. They are saved in
`cache/cleanup.json`, and the bot reads them again at every run, so nothing needs a restart. A
setting in `.env` wins over PRTS Control. 0 turns a rule off.

| What | Default | `.env` setting |
|---|---|---|
| Attachments (pictures, GIFs, files people send, in `inbox/`) are deleted this long after the reply in that chat, Claude or local model | 10 minutes | `PRTS_INBOX_AFTER_REPLY_MINUTES` |
| ...and at the latest after this, answered or not (0 = keep all, also no deleting after the reply) | 1 hour | `PRTS_INBOX_KEEP_MINUTES` |
| Saved narrator chats in `logs/chat-logs/` (they hold the Discord messages) are deleted after | 90 days | `PRTS_CHAT_LOGS_KEEP_DAYS` |
| A `logs/*.log` over this size is cut to its newest part | 5 MB | `PRTS_LOG_MAX_MB` |
| The clean-up runs every | 10 minutes | `PRTS_CLEANUP_EVERY_MINUTES` |

Your archive records are never deleted. On Windows, `bot.log` and `llama.log` (held open while
they run) become `bot.old.log` / `llama.old.log` at the next restart once they pass 10 MB.

## Configuration

Settings come from the real environment, then `<repo>/.env` (or `PRTS_ENV_FILE`), then
`~/.claude/channels/discord/.env`. The first one that sets a variable wins.
[`.env.example`](.env.example) lists them all, and the
[Configuration](https://github.com/Miuawa/prts-discord-bot/wiki/Configuration) wiki page groups
them by purpose. Module settings are in each module's README.

<details>
<summary><b>All settings</b></summary>

| Variable | Default | What it does |
|---|---|---|
| `DISCORD_BOT_TOKEN` | (required) | Bot token. Prefer `~/.claude/channels/discord/.env`. |
| `DISCORD_STATE_DIR` | `~/.claude/channels/discord` | Folder of the token `.env`, `access.json`, `bridge.key`, `inbox/`. Set it in the real environment. |
| `DISCORD_ACCESS_MODE` | (unset) | `static`: read `access.json` once, never write it (pairing off). |
| `PRTS_ENV_FILE` | `<repo>/.env` | Other location for the repo settings file. |
| `PRTS_MODULES` | (empty) | Modules to load, comma-separated folder names under `modules/`. |
| `PRTS_MODULES_DIR` | `<repo>/modules` | Where modules are looked up. |
| `PRTS_TERMINAL_STYLE` | `off` | `on` makes the terminal look (work in progress) the default for people who never chose with `/preferences terminal`. |
| `PRTS_EMOJI` | `on` | `off` stops PRTS from uploading its custom emoji (class icons, stars, LMD, materials) to its own Discord application; cards then show plain text. |
| `PRTS_WEB_SEARCH` | `off` | `on` lets local and other API models search the web and read links (Exa's free hosted search, no key). |
| `PRTS_NARRATOR_WAIT`, `PRTS_NARRATOR_RETRY` | `90`, `15` | When the narrator has a backend after it in the list (`auto`, `PRTS_BACKENDS`, PRTS Control): seconds of narrator silence before the next backend answers, and minutes it keeps answering. |
| `PRTS_BACKEND` | `claude-code` | Who answers `/prts`: `claude-code`, `anthropic`, `openai-compatible`, `auto`. |
| `PRTS_BACKENDS` | (unset) | Several backends in priority order with fallback, e.g. `claude-code,local,api,anthropic`; wins over `PRTS_BACKEND`. PRTS Control's `cache/models.json` wins over both. |
| `PRTS_ROUTE_RETRY` | `5` | Minutes a backend whose call failed is skipped before it is tried again. |
| `PRTS_REMOTE_BASE_URL`, `PRTS_REMOTE_MODEL`, `PRTS_REMOTE_API_KEY` | (unset) | The `api` backend: a hosted OpenAI-compatible service. |
| `PRTS_ANTHROPIC_MODEL` | (unset) | Model for the `anthropic` backend when it is one of several. |
| `PRTS_AUTO_FALLBACK` | `openai-compatible` | API backend `auto` uses while no narrator is connected. |
| `PRTS_MODEL` | `claude-sonnet-5-5` (anthropic) / `local` | Model id for the API backend. |
| `PRTS_BASE_URL` | `http://127.0.0.1:8081/v1` | OpenAI-compatible server, up to `/v1`. |
| `PRTS_API_KEY` | (unset) | OpenAI-compatible bearer key. |
| `ANTHROPIC_API_KEY` / `PRTS_ANTHROPIC_API_KEY` | (unset) | Anthropic key. |
| `PRTS_EFFORT` | `medium` | Anthropic effort: `low` to `max`. |
| `PRTS_TEMPERATURE` | `0.7` | OpenAI-compatible temperature (`none` leaves it out). |
| `PRTS_MAX_TOKENS` | 16000 (anthropic) / 1400 | Reply length limit. |
| `PRTS_MAX_TOKENS_FIELD` | `max_tokens` | `max_completion_tokens` for newer OpenAI models. |
| `PRTS_EXTRA_BODY` | `{}` | JSON merged into OpenAI-compatible requests (e.g. `{"chat_template_kwargs":{"enable_thinking":false}}`). |
| `PRTS_LABEL` | backend name | Name of the model in logs and `/status`. |
| `PRTS_VISION` | `auto` | Send image attachments (the message's, and the replied-to message's) to API models: `auto` (and answer from the text if the model rejects images), `on`, `off`. Local models need a vision projector (mmproj) loaded. |
| `PRTS_REFUSAL_FALLBACK` | `off` | Anthropic: `on` re-runs a declined turn on a fallback model chosen by the API. |
| `PRTS_TIMEOUT` | `300` | Seconds to wait for an API model's reply. |
| `PRTS_MAX_IMAGES` | `4` | Images per message for API models (8 MB each at most). |
| `PRTS_PERSONA_FILE` | built-in | Text file with your own `/prts` persona for API backends. |
| `PRTS_AI_HISTORY` | `<cache>/ai-history.json` | Per-channel history for API backends. |
| `PRTS_NARRATOR_MODEL` | `sonnet` | Model the launchers pass to `claude --model`. |
| `PRTS_LAUNCHER` | (unset) | `1` makes `server.ts` connect to the bot. Set only by the narrator launchers. |
| `PRTS_BRIDGE_PORT` | `47823` | Port of the local bridge (127.0.0.1 only). |
| `LLAMA_MODEL` | (required for the unit) | `-hf` model for `linux/systemd/llama-server.service`, e.g. `user/model-GGUF:Q4_K_M`. |
| `LLAMA_HOST`, `LLAMA_PORT` | `127.0.0.1`, `8081` | Where `llama-server` listens. |
| `LLAMA_ARGS` | `-c 32768 --parallel 1 -ngl 99` | Extra `llama-server` flags. |
| `PRTS_DATA_DIR` | `<repo>/data` | Community sheet copies (`sheets/`) and `stories.json`. |
| `PRTS_CACHE_DIR` | `<repo>/cache` | Game data cache, histories, reminders. |
| `PRTS_STORIES_JSON` | `<data>/stories.json` | Optional story index for `/story`. |
| `PRTS_NO_SHEET_REFRESH` | (unset) | `1` stops pulling the community Google Sheets every 6 hours. |
| `PRTS_USER_AGENT` | `PRTS-Discord-bot/1.0 (...)` | User-Agent for wiki, sheets and game data requests. |
| `PRTS_MUSIC_DIR` | `<repo>/music` | Local music library for `/music`. |
| `PRTS_YTDLP`, `PRTS_FFPROBE` | `yt-dlp`, `ffprobe` | Program paths. |

</details>

## Modules

Modules are add-ons you switch on yourself. Enable bot modules with `PRTS_MODULES=<name>`
(comma-separated) in `.env` and restart the bot; without `PRTS_MODULES`, none are loaded.
Desktop modules like `control` are installed separately and don't go in `PRTS_MODULES`. A module
from elsewhere goes into `modules/<name>/`. To write your own, see [docs/modules.md](docs/modules.md).

| Module | What it does | Guide |
|---|---|---|
| `control` | [PRTS Control](#prts-control), a desktop tool (Linux and Windows): a tray icon and window to start, stop and autostart the bot and its AI backends, with live logs. Not loaded by the bot; install it with its script. | [modules/control/README.md](modules/control/README.md) |

The roleplay module (`/rp`) was removed on 2026-12-01 for a rework; its last version is the
git tag `roleplay-module-v1`.

## How it works

```
Discord ──► src/bot.ts ── instant commands, music, access control (always on)
              │   │
              │   ├── modules/<name>/index.ts      optional add-ons (PRTS_MODULES)
              │   │
              │   └── AI turns, per the backend settings:
              │         claude-code ──► WebSocket on 127.0.0.1 ──► src/server.ts ◄─ MCP ─ Claude Code narrator
              │         anthropic ─────► Anthropic Messages API (official SDK)
              │         openai-compatible ► any /v1/chat/completions server
              ▼
           replies posted to Discord
```

<details>
<summary><b>Where things are in <code>src/</code></b></summary>

| Path | Role |
|---|---|
| `src/bot.ts` | The Discord connection: access control, slash commands, module loading, the bridge for Claude Code, and routing of AI turns. Keeps running when Claude restarts. |
| `src/server.ts` | MCP server Claude Code loads (from `.mcp.json`). Relays Discord events to Claude and its `reply`/`react`/`edit_message`/`fetch_messages`/`download_attachment` calls back to the bot. Connects only when `PRTS_LAUNCHER=1`. |
| `src/ai/` | Backend settings (`config.ts`), the Anthropic and OpenAI-compatible clients (`providers.ts`), history and turn handling for API models (`turns.ts`), the `/prts` prompt (`chat.ts`), web search (`websearch.ts`). |
| `src/modules.ts` | The module interface and loader. |
| `src/ark.ts`, `ark/`, `arkplus.ts`, `plus/` | Arknights commands (game data from the ArknightsAssets GitHub mirror, community sheets, wiki, story reader). `ark.ts` and `arkplus.ts` route them; `ark/` and `plus/` have one file per command plus the shared game data and sheets. |
| `src/equip.ts`, `enemy.ts` | Parsing of module effects and enemy handbook data from the game tables. |
| `src/clearance.ts`, `clearance-command.ts` | Security clearance levels, cooldowns and `/clearance`. |
| `src/archive.ts`, `archive-term.ts` | Real-time logging: "Log to PRTS", `/log` and `/archive`. |
| `src/codename-command.ts`, `names.ts`, `style.ts` | `/preferences`: codenames and the terminal look. |
| `src/theme.ts`, `pages.ts`, `common.ts` | The shared PRTS look (colours, header, footer), page buttons for long replies, and shared URLs and helpers. |
| `src/visits.ts` | Visit times for PRTS-style greetings in `/prts`. |
| `src/music.ts`, `music/`, `lyrics.ts`, `voice.ts` | Music player, lyrics lookup, voice lines. |
| `src/env.ts`, `paths.ts` | Settings loading and shared folder locations. |

</details>

## Troubleshooting

- **`/prts` stays on "thinking", or "narrative core unavailable"**: the chosen AI isn't
  answering. `/status` shows which backend answers and whether it can be reached. For
  `claude-code`, check that Claude Code was started in the repo root with `PRTS_LAUNCHER=1`
  and `--dangerously-load-development-channels server:discord`.
- **The `discord` MCP server never loads**: Claude Code only starts servers from a project
  `.mcp.json` after you approve them. Approve it when asked, or put
  `{"enabledMcpjsonServers": ["discord"]}` in `.claude/settings.local.json`
  (see [`.claude/settings.local.json.example`](.claude/settings.local.json.example)).
- **Don't** start the narrator with `--channels plugin:discord@claude-plugins-official`: that
  listens to the official plugin, which has none of these slash commands.
- **Claude Code bills an API key instead of your subscription**: `ANTHROPIC_API_KEY` is set in
  its environment. Keep that key only in a `.env` file the bot reads, not in your shell profile.
- **"Insufficient permissions."**: the user's clearance is too low for that function
  (`/clearance view` shows theirs). **"Identity verification failed"**: they are on the block list,
  or `dmPolicy` is `disabled`.
- **Bot exits with code 3**: another copy already holds the bridge port. Stop it first.
- **Bot exits with code 4** ("not starting: PRTS is running on ..."): PRTS runs on another
  device. Answer the card in your Discord DMs, stop it there, or use takeover (see
  [One copy at a time](#one-copy-at-a-time)).
- **Plain messages in a server channel are ignored**: the channel needs a `groups` entry in
  `access.json` (and an @mention, unless `requireMention` is false), or must be owned by a module.
- **The local model doesn't see images, or llama-server crashes on one**: the model needs its
  vision projector (`llama-server -hf` downloads it when the repo has one; `/props` then shows
  `"vision": true`). On a small GPU it may not fit next to the model: lower the context
  (`-c 24576` instead of 32768 freed enough on an 8 GB card) and add `--image-max-tokens 1024`
  so a photo doesn't become thousands of tokens. `--no-mmproj-offload` (vision on the CPU)
  also avoids the crash, but a photo then takes 30 s to several minutes. `PRTS_VISION=off`
  stops sending images.
- **A module doesn't load**: the log says why (`prts modules: ...`). The folder must be
  `modules/<name>/index.ts` and the name must be in `PRTS_MODULES`.
- **`/tier`, `/farm`, `/base` and module ratings are empty**: the sheet copies are created about 20 s
  after start; check the log for Google errors.
- **Slash commands don't show up**: Discord can take a while after the first registration;
  restart the Discord client.

More in the [Troubleshooting](https://github.com/Miuawa/prts-discord-bot/wiki/Troubleshooting)
and [FAQ](https://github.com/Miuawa/prts-discord-bot/wiki/FAQ) wiki pages. Still stuck?
[Open an issue](https://github.com/Miuawa/prts-discord-bot/issues/new/choose).

## Development

```bash
bun run check      # type check, tests (offline, no keys), dry run
bun run format     # Biome formatter
bun run replies    # before/after check: what ~20 commands answer, compared with tests/replies/
bun run docs       # are README, /help and the docs in sync with the commands? (see below)
bun run screenshots   # redraw the README screenshots in docs/screenshots/
```

`bun run replies` runs a fixed set of commands (no AI, no Discord; it does use the game data,
wiki and Myrtle) and compares their replies with the saved ones, listing every reply that
changed with a short diff. After an intended change, `bun run replies --update` saves the new
baseline. `bun run replies operator` runs only the cases whose name contains "operator".

`bun run docs` compares the commands PRTS registers (`bun src/bot.ts --dry-run --json`) with the
README's command tables, and with `--wiki <folder>` the wiki's Commands page (a clone of the
`.wiki` repository); CI runs both, and the wiki part only warns because it is updated
separately. `/help` coverage is a test (`tests/help.test.ts`).

Releases: add a `## x.y.z (date)` section to the [CHANGELOG](CHANGELOG.md)
(`bun run release-notes --draft` lists the commits since the last tag to start from), set the same
version in `package.json`, then push the tag `vx.y.z`. The Release workflow creates the GitHub
release from that section and prepares a short plain-text post for Ko-fi in the run's summary
(`bun run release-notes --kofi` prints it locally). Dependabot checks the dependencies and
GitHub Actions every Monday and opens a pull request only when something is out of date.

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) and the
[CHANGELOG](CHANGELOG.md).

## Security

- Never commit `.env`, `access.json`, `bridge.key`, `logs/` or `cache/`.
  `.gitignore` covers them; check `git status` before you push.
- Keep the token and API keys outside the repo (`~/.claude/channels/discord/.env`). The bot
  refuses to upload files from the state folder or the repo `.env` through `reply`.
- The bridge listens only on 127.0.0.1, needs the random key in `bridge.key`, refuses requests
  from web browsers (any `Origin` header) and logs refused connections.
- Logs never show the token, the bridge key, `*_KEY`/`*_TOKEN`/`*_SECRET` settings or anything
  shaped like a Discord bot token: they are replaced with `[redacted]` before a line is written.
- Only one copy runs per token, and PRTS warns you when the token logs in somewhere it didn't
  (see [One copy at a time](#one-copy-at-a-time)).
- Replies can mention users but never `@everyone`, `@here` or roles, whatever text they echo.
- `/music` plays only public links: addresses on the local machine or network are refused.
- In Docker the bot runs non-root on a read-only filesystem with no secrets in the image; see
  [docs/docker.md](docs/docker.md#security).
- Discord messages reach the AI as untrusted input. The narrator is told never to change
  access, files or settings because a message asked; keep Claude Code's permission prompts on.
- Found a vulnerability? See [SECURITY.md](SECURITY.md).

## Support

PRTS is free and stays free. If it's useful to you and you'd like to say thanks, tips on Ko-fi
are very welcome. They support my time on the code only; nothing in the bot is paid or locked.

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/D2X02BBLPY)

A star on GitHub, a bug report or a kind word helps too.

## Credits

PRTS stands on a lot of other people's work. The bot fetches from these sources at runtime or
links to them; the only game art kept in the repo is listed in [NOTICE](NOTICE). Thank you to all of them.

**Arknights**

- [Arknights](https://www.arknights.global) by Hypergryph and Studio Montagne, published
  worldwide by Yostar. The game, its characters, story, art, music and the PRTS name belong
  to them.

**Game data and story**

- [Timo's Arknights story reader](https://arknights.timo.beer): story pages and voice lines
  (`/story` and voice lines).
- [Arknights Terra Wiki](https://arknights.wiki.gg): `/wiki` search, character lookups,
  banner and event art for `/events announce` and story announcements, the PRTS logo, class
  icons, faction emblems and the Sanity icon.
- [ArknightsAssets/ArknightsGamedata](https://github.com/ArknightsAssets/ArknightsGamedata):
  English game data tables (operators, modules, factions, recruitment, stages, enemies, events).
- [yuanyan3060/ArknightsGameResource](https://github.com/yuanyan3060/ArknightsGameResource):
  operator avatars, enemy, skill and item icons (also used for PRTS's custom emoji).
- [Myrtle](https://myrtle.moe): player profiles for `/myrtle`, and operator art through its
  asset CDN.

**Community guides** (fan-made Google Sheets)

- [AK Tier List](https://docs.google.com/spreadsheets/d/1E7HmgKWiV8pKpJpvpVzziYxnaQTP01Vtw_PXEdL7XPA/edit) (`/tier`)
- [DragonGJY's module ratings](https://docs.google.com/spreadsheets/d/1A0_0XTAcDDtHkvyAwjTqEEzM8cf5h3E60u23ZVXw4eg/edit) (`/operator` module ratings)
- [PeterYR's farming sheet](https://docs.google.com/spreadsheets/d/1RRiTIYVUNUf-xW8ljAJdYEOuSo23lpjHkPa0-zuC_4k/htmlview) (`/farm`)
- [RIIC base skill guide](https://docs.google.com/spreadsheets/d/1zYc2JU46X0XWmV7s1503bN4feRdOMa1eehrTQ2jGaiE/edit) (`/base`)
- Linked from `/help command: links`: [Penguin Statistics](https://penguin-stats.io),
  [Arknights Toolbox](https://arkntools.app) and
  [TacticalBreakfast's mastery guides](https://docs.google.com/spreadsheets/d/1iJF12O6QOba1dlUVmobwvc1eBZE7FRB6-tKxmZEcG1I/).

**Music and lyrics**

- [yt-dlp](https://github.com/yt-dlp/yt-dlp) finds and streams the audio, and
  [FFmpeg](https://ffmpeg.org) decodes it. Songs come from wherever the link points
  (YouTube, SoundCloud, Bandcamp and so on); Spotify links are matched through Spotify's
  public oEmbed page.
- Lyrics: [LRCLib](https://lrclib.net), [Genius](https://genius.com),
  [Musixmatch](https://www.musixmatch.com) and YouTube Music.

**Web search for local models**

- [Exa](https://exa.ai)'s free hosted search, used when `PRTS_WEB_SEARCH=on`.

**Software**

- Anthropic's [Claude Code](https://code.claude.com) and its Discord channel plugin, which
  `src/bot.ts` and `src/server.ts` are based on (see [NOTICE](NOTICE)).
- [discord.js](https://discord.js.org) and `@discordjs/voice`, the
  [Model Context Protocol SDK](https://github.com/modelcontextprotocol/typescript-sdk),
  the [Anthropic SDK](https://github.com/anthropics/anthropic-sdk-typescript),
  [Zod](https://zod.dev), opusscript and `@snazzah/davey`, run on [Bun](https://bun.sh).
- Local models: any OpenAI-compatible server, such as
  [llama.cpp](https://github.com/ggml-org/llama.cpp)'s `llama-server`.
- Formatting by [Biome](https://biomejs.dev).

The PRTS Control logo ([modules/control](modules/control/README.md#logo)) and the other
Arknights pictures in the repo stay under their owners' rights.

## License

Apache License 2.0, see [LICENSE](LICENSE). `src/bot.ts` and `src/server.ts` are based on
Anthropic's Claude Code Discord plugin (Apache-2.0); see [NOTICE](NOTICE).
