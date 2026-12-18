# PRTS Control (desktop module)

A tray icon and a small window to switch the PRTS services on and off on a Linux desktop
(for Windows, see [Windows](#windows)),
without a terminal. It is a desktop tool, not part of the Discord bot: it has no bot code,
needs no `PRTS_MODULES` entry, and works whether or not other modules are enabled.

**What it does**

- Shows each service with its state (running, starting, stopping, off, failed).
- **Start / Stop** per service, **Start all / Stop all**, and a **Start on login** checkbox
  (`systemctl --user enable/disable`).
- **Backups** row: when the last nightly backup ran (or why it failed), how many are kept and
  when the next one runs, with **Back up now**, a **Nightly** checkbox (`prts-backup.timer`),
  its **Logs** and the backup **Folder**. It turns yellow when the timer is off or the newest
  backup is more than 36 hours old, red when the last one failed. See the main README, "Backups".
- **Clean-up** row: two dropdowns for how long the bot keeps attachments people send (1 hour /
  1 day / 1 week / Keep all) and saved narrator chats (30 / 90 days / 1 year / Keep all), and
  **Custom...** to type any value (also the wait after a reply, the log size limit and how often
  the clean-up runs). Saved in
  `cache/cleanup.json`; the bot picks the change up within 10 minutes. A value in the bot's `.env` wins. See the main README, "Clean-up".
- **Model** row: one row for everything that can answer `/prts` and the roleplay. **Backends...**
  picks which backends are switched on and their order: the Claude narrator, the local model
  (llama-server), a **hosted API** (any OpenAI-compatible service such as OpenRouter) and the
  **Anthropic API**. The bot uses the first switched-on backend that is available; when a call
  fails, the next one answers that same message, and the failed one rests for 5 minutes
  (`PRTS_ROUTE_RETRY`). Start / Stop and Start on login act on the backends that run on this PC
  (narrator, llama-server) and are switched on. The row's detail line shows the order, each
  backend red when it can answer, amber when it is not set up, grey when off. Saved in
  `cache/models.json`, which the bot re-reads at its next message (no restart); it never holds a
  key, only the name of the `.env` variable that does. Without that file the bot keeps using
  `PRTS_BACKENDS` or `PRTS_BACKEND` from `.env`.
- Explains what being off means for each service, and asks before stopping the Discord bot.
- **Logs** per service and **All logs**: a live view of the service journal
  (`journalctl --user -f`), with a level filter (everything, warnings, errors), a text
  filter, Pause, Clear and Copy all. Errors show in red, warnings in yellow. Also in the tray
  menu under Logs.
- **The PRTS look**, the same on Linux and Windows: near-black panels, PRTS red (`#e0383e`, the
  colour of the bot's cards and of the glowing diamond on PRTS's mainframe,
  [arknights.wiki.gg/wiki/PRTS](https://arknights.wiki.gg/wiki/PRTS)) for everything that runs
  normally, amber for warnings, changes and failures, grey for what is off. Each row has a PRTS
  diamond: lit red while running, a grey outline while off. The header greets you the way PRTS
  does in the story ("Good morning, Doctor.", "Good afternoon, Doctor.", "Welcome home,
  Doctor."), and the Status report says "Verified. All systems operational." when nothing needs
  attention (PRTS's line in *Pignus*). Logs open in a terminal-black view.
- **Settings...** (top right of the window, or "Settings (name, look)..." in the tray menu)
  holds how PRTS addresses you and the look.
- **Look**: under Settings, the PRTS theme or **System**, the normal windows of your desktop (a plain Windows 11 style app on
  Windows: its own controls, font, light or dark mode and accent colour, rounded cards, green /
  yellow / grey status dots instead of the PRTS diamonds, no PRTS headings or footer). Saved as `"theme"` in `settings.json` (below); `PRTS_CONTROL_THEME=prts|system`
  wins over it.
- **How PRTS addresses you**: "Doctor" by default, as in the game. Under **Settings...**, pick Doctor, the name of whoever is
  signed in to the computer, or a name you type. It is saved as `"name"` in `settings.json` next
  to your `services.json` (`~/.config/prts-control/settings.json`,
  `%APPDATA%\prts-control\settings.json`; `"@account"` means the signed-in user).
  `PRTS_CONTROL_NAME` wins over it.
- Tray icon: the PRTS diamond lit red = all running, amber = some running, changing, or PRTS
  runs on another device, grey outline = all off.
  Click it to open the window; right-click for a quick menu.
- Logo: `modules/control/linux/prts-logo.png` (included) is the app, window and menu icon,
  with the status diamond in the tray icon's corner. Point `PRTS_CONTROL_ICON`
  at another square PNG to use your own, and re-run `install.sh` so the app menu entry picks
  it up. See [Logo](#logo) below.

## Logo

`modules/control/linux/prts-logo.png` is the PRTS / Rhodes Island image from the Arknights
Terra Wiki ([File:PRTS.png](https://arknights.wiki.gg/wiki/File:PRTS.png), 180×180), so
PRTS Control has its icon on a fresh install.

That image is copyright Hypergryph Network Technology Co., Ltd. and is not covered by this
repo's license; it is included for this non-commercial fan project. See the official
[Terms and Conditions of Re-creation](https://www.arknights.global/fankit/guidelines) before
using it anywhere else.
- `prts_control.py --status` prints the states (and the backup and registry state) in a terminal and exits (no window).

By default it controls the units from `linux/install.sh`: `llama-server.service` (local model),
`prts-bot.service` (the Discord bot) and `prts-narrator.service` (the Claude Code narrator).
Units that aren't installed simply show as off.

## Requirements

- Linux with systemd user services (the PRTS units installed with `linux/install.sh`).
- Python 3 with PyQt6 (PySide6 also works):
  - Arch / CachyOS: `sudo pacman -S python-pyqt6`
  - Debian / Ubuntu: `sudo apt install python3-pyqt6`
  - Fedora: `sudo dnf install python3-pyqt6`
  - or `pip install --user PyQt6`
- A desktop with a system tray: KDE Plasma, Xfce, Cinnamon, or GNOME with the
  AppIndicator extension. Without a tray, the window opens on its own.

## Install

```bash
modules/control/linux/install.sh                 # app-menu entry + start at login
modules/control/linux/install.sh --no-autostart  # app-menu entry only
modules/control/linux/install.sh --uninstall     # remove both
```

Then open **PRTS Control** from the app menu. Only one copy runs at a time; quitting it from
the tray menu leaves the services running.

## Choose the services

Copy the list and edit your copy, so updates of the repo don't overwrite it:

```bash
mkdir -p ~/.config/prts-control
cp modules/control/linux/services.json ~/.config/prts-control/services.json
```

Each entry:

```json
{ "unit": "prts-bot.service", "label": "Discord bot", "detail": "shown under the name",
  "when_off": "shown while it is off", "confirm_stop": true }
```

`"backend": "claude-code"` or `"backend": "local"` puts an entry into the Model row instead of
a row of its own (the shipped lists do this for the narrator and llama-server).

Remove entries you don't use (for example `prts-narrator.service` on an API-only setup), or
add others, such as a module's units (`prts-rp-backup.timer`) or another model server.
Services start in list order and stop in reverse order. `PRTS_CONTROL_CONFIG=/path/file.json`
points it at another list.

## Windows

The same app runs on Windows: one program (`modules/control/prts_control.py`), the same window,
tray icon, menu, buttons and log viewer. Only the part underneath differs:

| | Linux | Windows |
|---|---|---|
| Start / Stop | `systemctl --user` | the `windows\` scripts (`start-llama.ps1` / `stop-llama.ps1`, `start-bot.bat` hidden / `stop-bot.ps1`, `start-narrator.bat` in its window / `stop-narrator.bat`) |
| Running? | systemd unit state | the process's command line (`match` in services.json) |
| Start on login | `systemctl --user enable` | a `PRTS <name>.cmd` in your Startup folder |
| Logs | the journal | log files (`logs\llama.log`, `logs\bot.log`, `logs\narrator.log` + the narrator helpers' logs, `logs\backup.log`); levels by keywords (error/failed = red, warn = yellow) |
| Terminal (a button in the Model's Logs window, and in the tray menu) | opens `tmux attach` in a terminal | brings the narrator's window to the front |
| Backups | `linux/backup.sh`, `prts-backup.timer` | `windows\backup.ps1` (zip in `%USERPROFILE%\PRTS-backups\bot`, newest 7), scheduled task "PRTS bot backup" at 03:30, hidden, catching up after the PC was off (the Nightly box, `backup.ps1 -Install` / `-Uninstall`) |
| App icon | the logo in the app menu entry | the logo as the Start menu / Startup shortcut icon (`install.ps1` turns it into `%APPDATA%\prts-control\prts-control.ico`) and in the taskbar |
| Take over | `linux/takeover.sh` | `windows\takeover-bot.bat` |

The **Terminal registry** row (both systems) shows "PRTS is running on *device name*" (this
device, or another one), turns yellow while PRTS runs elsewhere or this device waits for your
answer in Discord, and enables **Take over**. See the main README, "One copy at a time".

The Local model row runs `windows\start-llama.ps1`: llama.cpp's `llama-server.exe` (from PATH,
`winget install llama.cpp`, or `LLAMA_SERVER` in `.env`) with the same `.env` settings as the
Linux unit (`LLAMA_MODEL`, `LLAMA_HOST`, `LLAMA_PORT`, `LLAMA_ARGS`), restarted after a crash.
Without llama.cpp or `LLAMA_MODEL` it shows Failed and `logs\llama.log` says why. The narrator's
Logs show when it started and stopped (`logs\narrator.log`) plus the auto-accept and daily
restart helpers; its own screen is the window that Terminal brings to the front.

Install (Python 3.10+ from python.org or `winget install -e --id Python.Python.3.12`):

```powershell
powershell -ExecutionPolicy Bypass -File modules\control\windows\install.ps1               # Start menu + start at login
powershell -ExecutionPolicy Bypass -File modules\control\windows\install.ps1 -NoAutostart  # Start menu only
powershell -ExecutionPolicy Bypass -File modules\control\windows\install.ps1 -Uninstall
```

It installs PyQt6 for your user if needed. `py modules\control\windows\prts_control.py --status`
prints the states. To change the list, copy `modules\control\windows\services.json` to
`%APPDATA%\prts-control\services.json` and edit it (each entry: `unit`, `label`, `match`,
`start`, `stop`, optional `log`, `terminal`, `confirm_stop`; the file explains them).

## Troubleshooting

- **No tray icon**: your desktop has no system tray (on GNOME, install the AppIndicator
  extension). The window still opens from the app menu.
- **"needs PyQt6"**: install it (see Requirements); the message names the package.
- **"Local model" says Running, but nothing can reach it**: your llama.cpp package ships its
  own `llama-server.service`, which starts without a model on another port. Install the PRTS
  one with `linux/install.sh` (without `--no-llama`) and set `LLAMA_MODEL`, `LLAMA_HOST` and
  `LLAMA_PORT` in `.env`; it then takes the package unit's place. Check with
  `systemctl --user cat llama-server`: the first line should be a path under `~/.config`.
- **A service shows "Failed"**: press Start to try again, and press its **Logs** button
  (or run `journalctl --user -u <unit>`) to see why.
- **Start on login does nothing for the bot**: run `loginctl enable-linger "$USER"` if the
  services should also run while you are logged out.
