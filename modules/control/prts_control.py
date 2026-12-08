#!/usr/bin/env python3
"""PRTS Control: a tray icon and small window to switch the PRTS services on and off.

One app for Linux and Windows: the window, tray icon, menu and log viewer are
the same; only the part that starts, stops and watches the services differs.

- Linux: systemd --user units (linux/install.sh), logs from the journal,
  backups with linux/backup.sh and prts-backup.timer.
- Windows: the scripts in windows\\ (found running by their command line),
  logs from logs\\bot.log, start on login through the Startup folder, backups
  with windows\\backup.ps1 and the scheduled task "PRTS bot backup".

The services are listed in services.json: the user copy if it exists
(~/.config/prts-control/services.json, %APPDATA%\\prts-control\\services.json,
or PRTS_CONTROL_CONFIG), else linux/services.json or windows/services.json.

  Click the tray icon        open the window
  Right-click the tray icon  quick menu (toggle each service, start all, stop all, logs)
  Logs button / menu         live log of a service, or of all of them together

Run with --status to print the state of each service and exit (no window).
Start it through linux/prts_control.py or windows/prts_control.py.
"""
import json
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

# PRTS_CONTROL_PLATFORM=windows|linux overrides the detection (tests).
WINDOWS = os.environ.get("PRTS_CONTROL_PLATFORM", "windows" if os.name == "nt" else "linux") == "windows"
HERE = Path(__file__).resolve().parent
ROOT = Path(os.environ["PRTS_ROOT"]) if os.environ.get("PRTS_ROOT") else HERE.parents[1]
PLATFORM_DIR = HERE / ("windows" if WINDOWS else "linux")
CONFIG_HOME = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming")) if WINDOWS else Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config"))
USER_CONFIG = CONFIG_HOME / "prts-control" / "services.json"
CONFIG = Path(os.environ["PRTS_CONTROL_CONFIG"]) if os.environ.get("PRTS_CONTROL_CONFIG") else (USER_CONFIG if USER_CONFIG.exists() else PLATFORM_DIR / "services.json")
# Optional app icon: put any square PNG here (not shipped with the code; see README).
LOGO = Path(os.environ["PRTS_CONTROL_ICON"]) if os.environ.get("PRTS_CONTROL_ICON") else HERE / "linux" / "prts-logo.png"
# The name this device shows in the terminal registry (same setting as the bot).
THIS_DEVICE = os.environ.get("PRTS_INSTANCE_NAME") or (os.environ.get("COMPUTERNAME") if WINDOWS else None) or __import__("socket").gethostname()
NO_WINDOW = 0x08000000 if WINDOWS else 0  # CREATE_NO_WINDOW: no console flashes

DEFAULT_SERVICES = [
    {"unit": "llama-server.service", "label": "Local model", "detail": "llama-server", "when_off": ""},
    {"unit": "prts-bot.service", "label": "Discord bot", "detail": "prts-bot", "when_off": "PRTS is offline on Discord.", "confirm_stop": True},
    {"unit": "prts-narrator.service", "label": "Claude narrator", "detail": "prts-narrator", "when_off": ""},
]
BOT_UNIT = "prts-bot.service"


def load_services():
    try:
        return json.loads(CONFIG.read_text(encoding="utf-8"))["services"]
    except (OSError, ValueError, KeyError):
        return DEFAULT_SERVICES


def human_size(n):
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024


BACKUP_STALE_HOURS = 36


def backup_summary(info, last, next_run):
    """Fills info['level'] / info['summary'] from the last backup.json and the next run (same on both systems)."""
    parts = []
    level = "ok"
    if info["running"]:
        parts.append("backing up now...")
        level = "busy"
    elif last is None:
        parts.append("no backup yet")
        level = "warn"
    else:
        from datetime import datetime
        info["dir"] = last.get("dir")
        try:
            when = datetime.fromisoformat(last["time"])
            age_h = (datetime.now(when.tzinfo) - when).total_seconds() / 3600
            when_text = when.strftime("%Y-%m-%d %H:%M")
        except (KeyError, ValueError, TypeError):
            age_h, when_text = None, "unknown time"
        if last.get("ok"):
            parts.append(f"last {when_text}, {human_size(last.get('size', 0))}, {last.get('kept', '?')} kept")
            if info["enabled"] and age_h is not None and age_h > BACKUP_STALE_HOURS:
                parts.append(f"older than {BACKUP_STALE_HOURS} h")
                level = "warn"
        else:
            parts.append(f"FAILED {when_text}: {last.get('error') or 'see Logs'}")
            level = "bad"
    if info["enabled"]:
        if next_run:
            parts.append("next " + next_run)
    else:
        parts.append("nightly backup is off")
        if level == "ok":
            level = "warn"
    info["level"], info["summary"] = level, " · ".join(parts)
    return info


def read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return None


# ───────────────────────────── Clean-up choices ─────────────────────────────
# The bot reads cache/cleanup.json at every sweep (src/inbox.ts, src/logs.ts), so a change
# applies within 10 minutes without a restart. PRTS_INBOX_KEEP_MINUTES and
# PRTS_CHAT_LOGS_KEEP_DAYS in the bot's .env win over this file. 0 = keep everything.
CACHE_DIR = Path(os.environ["PRTS_CACHE_DIR"]) if os.environ.get("PRTS_CACHE_DIR") else ROOT / "cache"
CLEANUP_FILE = CACHE_DIR / "cleanup.json"
CLEANUP_DEFAULTS = {"afterReplyMinutes": 10, "inboxMinutes": 60, "sweepMinutes": 10, "chatLogDays": 90, "logMaxMB": 5}
INBOX_CHOICES = [(60, "1 hour"), (1440, "1 day"), (10080, "1 week"), (0, "Keep all")]
CHAT_CHOICES = [(30, "30 days"), (90, "90 days"), (365, "1 year"), (0, "Keep all")]


def read_cleanup():
    f = read_json(CLEANUP_FILE) or {}
    out = dict(CLEANUP_DEFAULTS)
    for k in out:
        v = f.get(k)
        if isinstance(v, (int, float)) and v >= 0:
            out[k] = int(v)
    return out


def write_cleanup(key=None, value=None, all_values=None):
    c = read_cleanup()
    if all_values is not None:
        c.update({k: int(v) for k, v in all_values.items() if k in CLEANUP_DEFAULTS})
    else:
        c[key] = int(value)
    CLEANUP_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = CLEANUP_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(c, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, CLEANUP_FILE)
    return c


def span_text(minutes):
    if minutes % 10080 == 0:
        n, unit = minutes // 10080, "week"
    elif minutes % 1440 == 0:
        n, unit = minutes // 1440, "day"
    elif minutes % 60 == 0:
        n, unit = minutes // 60, "hour"
    else:
        n, unit = minutes, "minute"
    return f"{n} {unit}{'' if n == 1 else 's'}"


def cleanup_summary(c):
    if not c["inboxMinutes"]:
        files = "attachments kept"
    elif c["afterReplyMinutes"]:
        files = f"attachments {span_text(c['afterReplyMinutes'])} after the reply, {span_text(c['inboxMinutes'])} at most"
    else:
        files = f"attachments after {span_text(c['inboxMinutes'])}"
    chats = f"saved chats after {span_text(c['chatLogDays'] * 1440)}" if c["chatLogDays"] else "saved chats kept"
    return f"Deletes {files} · {chats}"


# ───────────────────────────── Linux: systemd ─────────────────────────────
class Systemd:
    name = "systemd"
    BACKUP_UNIT, BACKUP_TIMER = "prts-backup.service", "prts-backup.timer"
    BACKUP_STATUS = Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local" / "state")) / "prts" / "backup.json"
    backup_hint = "Run linux/backup.sh now (prts-backup.service)"
    nightly_hint = "Back up every night at 03:30 (prts-backup.timer)"
    not_installed = "not installed (run linux/install.sh)"
    backup_id = BACKUP_TIMER

    @staticmethod
    def systemctl(*args, timeout=5):
        try:
            r = subprocess.run(["systemctl", "--user", *args], capture_output=True, text=True, timeout=timeout)
            return r.returncode, (r.stdout or r.stderr).strip()
        except (OSError, subprocess.TimeoutExpired) as e:
            return 1, str(e)

    def refresh(self):
        pass

    def state(self, s):
        """('active' | 'activating' | 'deactivating' | 'inactive' | 'failed' | ..., enabled: bool)"""
        _, active = self.systemctl("is-active", s["unit"])
        _, enabled = self.systemctl("is-enabled", s["unit"])
        return (active.splitlines()[0] if active else "unknown"), enabled.startswith("enabled")

    def act(self, verb, s):
        """Start/stop without waiting: the window keeps refreshing while systemd works."""
        try:
            subprocess.Popen(["systemctl", "--user", verb, "--no-block", s["unit"]], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except OSError:
            pass

    def set_login(self, s, on):
        return self.systemctl("enable" if on else "disable", s["unit"])

    def log_label(self, s):
        return s["unit"]

    def backup_info(self):
        code, load = self.systemctl("show", self.BACKUP_TIMER, "-p", "LoadState", "--value")
        info = {"installed": code == 0 and load == "loaded", "enabled": False, "running": False,
                "level": "off", "summary": self.not_installed, "dir": None}
        if not info["installed"]:
            return info
        _, en = self.systemctl("is-enabled", self.BACKUP_TIMER)
        info["enabled"] = en.startswith("enabled")
        _, act_state = self.systemctl("is-active", self.BACKUP_UNIT)
        info["running"] = act_state.startswith("activating")
        nxt = None
        if info["enabled"]:
            _, n = self.systemctl("show", self.BACKUP_TIMER, "-p", "NextElapseUSecRealtime", "--value")
            if n and n != "n/a":
                nxt = " ".join(n.split()[1:3])[:16]
        return backup_summary(info, read_json(self.BACKUP_STATUS), nxt)

    def backup_now(self):
        self.act("start", {"unit": self.BACKUP_UNIT})

    def set_backup_timer(self, on):
        return self.systemctl(*(["enable", "--now"] if on else ["disable", "--now"]), self.BACKUP_TIMER)

    def backup_log_service(self):
        return {"unit": self.BACKUP_UNIT, "label": "Backups"}

    def open_folder(self, path):
        from_qt_start("xdg-open", [path])

    def open_terminal(self, s):
        """Runs the service's 'terminal' command in a terminal window ($TERMINAL or the first one found)."""
        import shutil
        cmd = s["terminal"]
        choices = [os.environ.get("TERMINAL", ""), "konsole", "kitty", "alacritty", "gnome-terminal", "xfce4-terminal", "foot", "wezterm", "xterm"]
        for t in filter(None, choices):
            path = shutil.which(t)
            if not path:
                continue
            base = os.path.basename(path)
            if base == "gnome-terminal":
                argv = ["--", "sh", "-c", cmd]
            elif base in ("kitty", "foot"):
                argv = ["sh", "-c", cmd]
            elif base == "wezterm":
                argv = ["start", "--", "sh", "-c", cmd]
            else:
                argv = ["-e", "sh", "-c", cmd]
            from_qt_start(path, argv)
            return None
        return f"No terminal program found. Run this yourself:\n\n{cmd}"

    def take_over(self):
        from_qt_start("bash", [str(ROOT / "linux" / "takeover.sh")])

    def journal(self, units, prio, needle):
        """The journalctl arguments for the log window."""
        args = ["--user", "--follow", "--lines", "300", "--output", "json", "--no-pager"]
        for u in units:
            args += ["--unit", u]
        if prio:
            args += ["--priority", prio]
        if needle:
            args += ["--grep", needle, "--case-sensitive=false"]
        return args


# ───────────────────────────── Windows: scripts ─────────────────────────────
def rel(p):
    """A path from services.json (written with backslashes) under the repo root."""
    return ROOT / p.replace("\\", "/")


def log_files(s):
    """The service's log files (services.json "log": one path or a list)."""
    v = s.get("log")
    return [v] if isinstance(v, str) else list(v or [])


def run_spec(spec):
    """Runs a start/stop spec without waiting: hidden:<bat>, console:<bat>, ps:<ps1>, or a plain command."""
    if not spec:
        return
    kind, _, target = spec.partition(":") if spec.split(":", 1)[0] in ("hidden", "console", "ps") else ("", "", spec)
    path = str(rel(target)) if target else ""
    try:
        if kind == "hidden":
            subprocess.Popen(["wscript.exe", str(ROOT / "windows" / "run-hidden.vbs"), path], cwd=ROOT, creationflags=NO_WINDOW)
        elif kind == "console":
            subprocess.Popen(["cmd.exe", "/c", "start", "", path], cwd=ROOT, creationflags=NO_WINDOW)
        elif kind == "ps":
            subprocess.Popen(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path], cwd=ROOT, creationflags=NO_WINDOW)
        else:
            subprocess.Popen(spec, cwd=ROOT, shell=True, creationflags=NO_WINDOW)
    except OSError:
        pass


def processes():
    """[(name, command line)] of every process, through PowerShell (one call for all services)."""
    ps = "Get-CimInstance Win32_Process | Select-Object Name,CommandLine | ConvertTo-Json -Compress"
    try:
        r = subprocess.run(["powershell.exe", "-NoProfile", "-Command", ps], capture_output=True, text=True, timeout=20, creationflags=NO_WINDOW)
        rows = json.loads(r.stdout or "[]")
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return None
    if isinstance(rows, dict):
        rows = [rows]
    return [((p.get("Name") or "").lower(), (p.get("CommandLine") or "").lower()) for p in rows]


def is_running(s, procs):
    if not s.get("match"):
        return False
    name, *parts = [m.lower() for m in s["match"]]
    return any(n.startswith(name.removesuffix(".exe")) and all(x in cmd for x in parts) for n, cmd in procs)


class WindowsScripts:
    name = "windows"
    BACKUP_TASK = "PRTS bot backup"
    BACKUP_SCRIPT = ROOT / "windows" / "backup.ps1"
    BACKUP_STATUS = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "prts" / "backup.json"
    STARTUP = CONFIG_HOME / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup"
    backup_hint = "Run windows\\backup.ps1 now"
    nightly_hint = "Back up every night at 03:30 (scheduled task \"PRTS bot backup\")"
    not_installed = "windows\\backup.ps1 is missing"
    backup_id = BACKUP_TASK
    PENDING_S = 45  # how long "Starting..." / "Stopping..." may show before it counts as failed

    def __init__(self, procs_fn=processes):
        self.procs_fn = procs_fn
        self.procs = None
        self.pending = {}  # unit -> ("activating" | "deactivating", since)
        self.failed = set()
        self.lock = threading.Lock()
        self.busy = False
        self.task = None  # cached scheduled task info
        self.task_at = 0.0

    def refresh(self, wait=False):
        """Reads the process list on a worker thread (it takes a moment on Windows)."""
        if self.busy:
            return
        self.busy = True

        def work():
            p = self.procs_fn()
            # The scheduled task changes rarely: ask schtasks at most every 30 s.
            t = self.query_task() if wait or time.time() - self.task_at > 30 else self.task
            with self.lock:
                if p is not None:
                    self.procs = p
                if t is not self.task:
                    self.task, self.task_at = t, time.time()
            self.busy = False

        if wait:
            work()
        else:
            threading.Thread(target=work, daemon=True).start()

    def running(self, s):
        with self.lock:
            procs = self.procs
        return None if procs is None else is_running(s, procs)

    def state(self, s):
        on = self.running(s)
        unit = s["unit"]
        p = self.pending.get(unit)
        if p:
            want, since = p
            if (want == "activating" and on) or (want == "deactivating" and on is False):
                self.pending.pop(unit, None)
            elif time.time() - since > self.PENDING_S:
                self.pending.pop(unit, None)
                if want == "activating":
                    self.failed.add(unit)
            else:
                return want, self.login_file(s).exists()
        if on:
            self.failed.discard(unit)
        active = "active" if on else "unknown" if on is None else "failed" if unit in self.failed else "inactive"
        return active, self.login_file(s).exists()

    def act(self, verb, s):
        spec = s.get("start" if verb == "start" else "stop")
        if not spec:
            return
        self.failed.discard(s["unit"])
        self.pending[s["unit"]] = ("activating" if verb == "start" else "deactivating", time.time())
        run_spec(spec)

    def login_file(self, s):
        return self.STARTUP / f"PRTS {s['label']}.cmd"

    def set_login(self, s, on):
        """Start on login = a small .cmd in the Startup folder that runs the service's start spec."""
        f = self.login_file(s)
        try:
            if not on:
                f.unlink(missing_ok=True)
                return 0, ""
            if not s.get("start"):
                return 1, f"{s['label']} has no start command in services.json."
            kind, _, target = s["start"].partition(":")
            path = rel(target)
            line = {"hidden": f'wscript.exe "{ROOT / "windows" / "run-hidden.vbs"}" "{path}"', "console": f'start "" "{path}"',
                    "ps": f'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{path}"'}.get(kind, s["start"])
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_text(f'@echo off\r\nrem Made by PRTS Control ("Start on login"). Untick it there to remove this file.\r\ncd /d "{ROOT}"\r\n{line}\r\n', encoding="utf-8")
            return 0, ""
        except OSError as e:
            return 1, str(e)

    def log_label(self, s):
        return ", ".join(log_files(s)) or "no log file"

    # Backups: windows\backup.ps1 + a scheduled task.
    def query_task(self):
        """The backup task through PowerShell (schtasks' text output depends on the Windows language)."""
        ps = (f"$t = Get-ScheduledTask -TaskName '{self.BACKUP_TASK}' -ErrorAction SilentlyContinue; "
              "if (-not $t) { '{\"exists\":false}'; exit 0 }; $i = $t | Get-ScheduledTaskInfo; "
              "@{ exists = $true; state = [string]$t.State; "
              "next = $(if ($i.NextRunTime) { $i.NextRunTime.ToString('yyyy-MM-dd HH:mm') } else { $null }) } | ConvertTo-Json -Compress")
        try:
            r = subprocess.run(["powershell.exe", "-NoProfile", "-Command", ps], capture_output=True, text=True,
                               timeout=20, creationflags=NO_WINDOW)
            t = json.loads(r.stdout or "null")
        except (OSError, ValueError, subprocess.TimeoutExpired):
            return None
        if not isinstance(t, dict):
            return None
        if not t.get("exists"):
            return {"exists": False}
        state = str(t.get("state", ""))
        return {"exists": True, "next": t.get("next"), "enabled": state != "Disabled", "running": state == "Running"}

    def backup_info(self):
        info = {"installed": self.BACKUP_SCRIPT.exists(), "enabled": False, "running": False, "level": "off",
                "summary": self.not_installed, "dir": None}
        if not info["installed"]:
            return info
        with self.lock:
            task, procs = self.task, self.procs
        info["enabled"] = bool(task and task.get("exists") and task.get("enabled"))
        info["running"] = bool((task and task.get("running")) or (procs and any("backup.ps1" in c and "-install" not in c and "-uninstall" not in c and "-list" not in c for _, c in procs)))
        return backup_summary(info, read_json(self.BACKUP_STATUS), task.get("next") if task else None)

    def backup_now(self):
        run_spec("ps:windows\\backup.ps1")

    def set_backup_timer(self, on):
        """Nightly on/off: windows\\backup.ps1 -Install / -Uninstall (the scheduled task, like prts-backup.timer)."""
        flag = "-Install" if on else "-Uninstall"
        try:
            r = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(self.BACKUP_SCRIPT), flag],
                               capture_output=True, text=True, timeout=30, creationflags=NO_WINDOW)
            self.refresh(wait=True)
            return r.returncode, (r.stdout or r.stderr).strip()
        except (OSError, subprocess.TimeoutExpired) as e:
            return 1, str(e)

    def backup_log_service(self):
        return {"unit": "prts-backup", "label": "Backups", "log": "logs\\backup.log"}

    def open_folder(self, path):
        try:
            os.startfile(path)  # noqa: only on Windows
        except (AttributeError, OSError):
            pass

    def open_terminal(self, s):
        """Brings the service's console window (its window title, 'terminal' in services.json) to the front.
        With 'window' (a script, e.g. narrator-window.ps1) it shows the hidden window, or hides it again."""
        if s.get("window"):
            try:
                r = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(rel(s["window"])),
                                    "-Action", "toggle"], timeout=20, creationflags=NO_WINDOW)
                if r.returncode == 0:
                    return None
            except (OSError, subprocess.TimeoutExpired):
                pass
        title = s["terminal"].replace("'", "''")
        ps = f"if (-not (New-Object -ComObject WScript.Shell).AppActivate('{title}')) {{ exit 1 }}"
        try:
            r = subprocess.run(["powershell.exe", "-NoProfile", "-Command", ps], timeout=10, creationflags=NO_WINDOW)
            if r.returncode == 0:
                return None
        except (OSError, subprocess.TimeoutExpired):
            pass
        return f"The {s['label']} window is not open. Start it first; it opens in its own window."

    def take_over(self):
        run_spec("hidden:windows\\takeover-bot.bat")


BACKEND = WindowsScripts() if WINDOWS else Systemd()


def registry(bot_running):
    """(summary, level) for the Terminal registry row, from logs/instance.json (written by the bot, src/instance.ts)."""
    reg = read_json(ROOT / "logs" / "instance.json")
    here = THIS_DEVICE
    if not reg:
        return (f"no record yet on {here} (start the bot once)", "off")
    host = reg.get("host") or "another device"
    st = reg.get("state")
    if st == "running" and bot_running:
        return (f"PRTS is running on {host} (this device)" + ("" if reg.get("registry") else ", registry unavailable"), "ok")
    if st == "waiting" and bot_running:
        return (f"PRTS is running on {host}. {here} is waiting: answer the card in your Discord DMs, or press Take over.", "warn")
    if st == "elsewhere":
        why = reg.get("why") or ""
        if reg.get("host"):
            return (f"PRTS is running on {host}" + (f" ({why})" if why else ""), "warn")
        return ("PRTS is running on another device" + (f": {why}" if why else ""), "warn")
    return (f"PRTS is not running on {here}", "off")


def bot_service(services):
    return next((s for s in services if s["unit"] in (BOT_UNIT, "prts-bot")), None)


def print_status():
    BACKEND.refresh(wait=True) if WINDOWS else None
    services = load_services()
    bot_on = False
    for s in services:
        a, e = BACKEND.state(s)
        if s is bot_service(services):
            bot_on = a == "active"
        print(f"{s['label']:<16} {s['unit']:<24} {a:<12} {'starts on login' if e else 'manual'}")
    b = BACKEND.backup_info()
    if b["installed"]:
        print(f"{'Backups':<16} {BACKEND.backup_id:<24} {b['summary']}")
    print(f"{'Registry':<16} {'':<24} {registry(bot_on)[0]}")
    print(f"{'Clean-up':<16} {'cache/cleanup.json':<24} {cleanup_summary(read_cleanup())}")


if __name__ == "__main__" and "--status" in sys.argv:
    print_status()
    sys.exit(0)

try:
    from PyQt6.QtCore import Qt, QTimer, QLockFile, QDir, QProcess
    from PyQt6.QtGui import QIcon, QPixmap, QPainter, QColor, QAction, QFontDatabase
    from PyQt6.QtWidgets import (QApplication, QSystemTrayIcon, QMenu, QWidget, QLabel, QPushButton,
                                 QCheckBox, QGridLayout, QVBoxLayout, QHBoxLayout, QMessageBox, QFrame,
                                 QPlainTextEdit, QComboBox, QLineEdit, QDialog, QFormLayout,
                                 QSpinBox, QDialogButtonBox)
except ImportError:
    try:
        from PySide6.QtCore import Qt, QTimer, QLockFile, QDir, QProcess
        from PySide6.QtGui import QIcon, QPixmap, QPainter, QColor, QAction, QFontDatabase
        from PySide6.QtWidgets import (QApplication, QSystemTrayIcon, QMenu, QWidget, QLabel, QPushButton,
                                       QCheckBox, QGridLayout, QVBoxLayout, QHBoxLayout, QMessageBox, QFrame,
                                       QPlainTextEdit, QComboBox, QLineEdit, QDialog, QFormLayout,
                                 QSpinBox, QDialogButtonBox)
    except ImportError:
        if WINDOWS:
            msg = "PRTS Control needs PyQt6. Install it with:\n\n  py -m pip install --user PyQt6\n\nor run modules\\control\\windows\\install.ps1."
        else:
            msg = ("PRTS Control needs PyQt6 (or PySide6). Install it from your distribution, for example\n"
                   "  Arch: sudo pacman -S python-pyqt6    Debian/Ubuntu: sudo apt install python3-pyqt6\n"
                   "  Fedora: sudo dnf install python3-pyqt6    or: pip install --user PyQt6")
        print(msg, file=sys.stderr)
        if WINDOWS:
            try:
                import ctypes
                ctypes.windll.user32.MessageBoxW(None, msg, "PRTS Control", 0x10)
            except (ImportError, AttributeError, OSError):
                pass
        else:
            for cmd in (["kdialog", "--error", msg], ["zenity", "--error", "--text", msg]):
                try:
                    subprocess.run(cmd, timeout=60)
                    break
                except (OSError, subprocess.TimeoutExpired):
                    continue
        sys.exit(1)


def from_qt_start(program, args):
    QProcess.startDetached(program, args)


GREEN, YELLOW, RED, GREY = "#3fb950", "#f2a33a", "#e5534b", "#8b949e"
STATE_TEXT = {"active": ("Running", GREEN), "activating": ("Starting...", YELLOW), "reloading": ("Starting...", YELLOW),
              "deactivating": ("Stopping...", YELLOW), "inactive": ("Off", RED), "failed": ("Failed", RED),
              "unknown": ("Checking...", GREY)}
LEVEL_COLOR = {"ok": GREEN, "busy": YELLOW, "warn": YELLOW, "bad": RED, "off": GREY}


def dot_icon(color, size=64, ring=None):
    pm = QPixmap(size, size)
    pm.fill(Qt.GlobalColor.transparent)
    p = QPainter(pm)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.setPen(Qt.PenStyle.NoPen)
    if ring:
        p.setBrush(QColor(ring))
        p.drawEllipse(0, 0, size, size)
    p.setBrush(QColor(color))
    m = size // 8 if ring else 2
    p.drawEllipse(m, m, size - 2 * m, size - 2 * m)
    p.end()
    return QIcon(pm)


def logo_pixmap(size):
    if not LOGO.is_file():
        return None
    pm = QPixmap(str(LOGO))
    if pm.isNull():
        return None
    return pm.scaled(size, size, Qt.AspectRatioMode.KeepAspectRatio, Qt.TransformationMode.SmoothTransformation)


def app_icon():
    """The logo if there is one, else a grey dot."""
    pm = logo_pixmap(256)
    return QIcon(pm) if pm else dot_icon(GREY)


def status_icon(color, size=64):
    """The logo with a status dot in its lower right corner, or just the dot without a logo."""
    logo = logo_pixmap(size)
    if logo is None:
        return dot_icon(color, size)
    pm = QPixmap(size, size)
    pm.fill(Qt.GlobalColor.transparent)
    p = QPainter(pm)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.drawPixmap((size - logo.width()) // 2, (size - logo.height()) // 2, logo)
    d = size * 7 // 16
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(QColor("#1b1f24"))
    p.drawEllipse(size - d, size - d, d, d)
    m = max(2, d // 7)
    p.setBrush(QColor(color))
    p.drawEllipse(size - d + m, size - d + m, d - 2 * m, d - 2 * m)
    p.end()
    return QIcon(pm)


LEVELS = [("Everything", None), ("Warnings and errors", "warning"), ("Errors only", "err")]
LEVEL_COLORS = {0: RED, 1: RED, 2: RED, 3: RED, 4: YELLOW}
MAX_LOG_LINES = 5000
ERROR_WORDS = re.compile(r"\b(error|failed|failure|exception|fatal|crash(ed)?)\b", re.I)
WARN_WORDS = re.compile(r"\b(warn(ing)?|refused|timed? ?out|not reachable|unavailable)\b", re.I)


def line_priority(text):
    """journald-like priority for a plain log line: 3 error, 4 warning, 6 info."""
    return 3 if ERROR_WORDS.search(text) else 4 if WARN_WORDS.search(text) else 6


class LogWindow(QWidget):
    """Live log of one or more services: the journal on Linux, log files on Windows. Stops following while hidden."""

    def __init__(self, services, title):
        super().__init__()
        self.services = services
        self.units = [s["unit"] for s in services]
        self.setWindowTitle(f"{title} - PRTS Control logs")
        self.proc = None
        self.buf = b""
        self.paused = False
        self.files = {}  # Windows: path -> (read position, unit)
        self.file_timer = QTimer(self)
        self.file_timer.timeout.connect(self.read_files)
        outer = QVBoxLayout(self)
        bar = QHBoxLayout()
        self.level = QComboBox()
        for label, _ in LEVELS:
            self.level.addItem(label)
        self.level.currentIndexChanged.connect(self.restart)
        self.filter = QLineEdit()
        self.filter.setPlaceholderText("Filter (text to match)")
        self.filter.setClearButtonEnabled(True)
        self.filter.returnPressed.connect(self.restart)
        self.pause_btn = QPushButton("Pause")
        self.pause_btn.clicked.connect(self.toggle_pause)
        clear = QPushButton("Clear")
        clear.clicked.connect(lambda: self.view.clear())
        copy = QPushButton("Copy all")
        copy.clicked.connect(lambda: QApplication.clipboard().setText(self.view.toPlainText()))
        for w in (self.level, self.filter, self.pause_btn, clear, copy):
            bar.addWidget(w)
        bar.setStretchFactor(self.filter, 1)
        outer.addLayout(bar)
        self.view = QPlainTextEdit()
        self.view.setReadOnly(True)
        self.view.setMaximumBlockCount(MAX_LOG_LINES)
        self.view.setLineWrapMode(QPlainTextEdit.LineWrapMode.NoWrap)
        self.view.setFont(QFontDatabase.systemFont(QFontDatabase.SystemFont.FixedFont))
        outer.addWidget(self.view)
        self.status = QLabel()
        self.status.setStyleSheet("color: gray")
        outer.addWidget(self.status)
        self.resize(1000, 560)

    def following(self):
        return ", ".join(BACKEND.log_label(s) for s in self.services)

    def restart(self):
        self.stop()
        self.view.clear()
        self.buf = b""
        prio = LEVELS[self.level.currentIndex()][1]
        needle = self.filter.text().strip()
        if isinstance(BACKEND, Systemd):
            self.proc = QProcess(self)
            self.proc.readyReadStandardOutput.connect(self.read_out)
            self.proc.readyReadStandardError.connect(
                lambda: self.append(None, bytes(self.proc.readAllStandardError()).decode(errors="replace").strip(), 3))
            self.proc.start("journalctl", BACKEND.journal(self.units, prio, needle))
            self.status.setText(f"Following {self.following()}  (journalctl --user)")
        else:
            self.files = {}
            for s in self.services:
                for name in log_files(s):
                    f = rel(name)
                    try:
                        start = max(0, f.stat().st_size - 64_000)  # about the last 300 lines
                    except OSError:
                        start = 0
                    self.files[f] = [start, s["unit"] if len(log_files(s)) == 1 else f.stem, start > 0]
            self.read_files()
            self.file_timer.start(1000)
            self.status.setText(f"Following {self.following()}")

    def stop(self):
        self.file_timer.stop()
        if self.proc is not None:
            self.proc.kill()
            self.proc.waitForFinished(1000)
            self.proc = None

    def wanted(self, prio, text):
        lvl = LEVELS[self.level.currentIndex()][1]
        if lvl == "err" and prio > 3 or lvl == "warning" and prio > 4:
            return False
        needle = self.filter.text().strip().lower()
        return not needle or needle in text.lower()

    def read_files(self):
        for f, st in self.files.items():
            pos, unit, partial = st
            try:
                size = f.stat().st_size
            except OSError:
                continue
            if size < pos:  # the file was started over (start-bot.bat does that)
                pos = 0
            if size == pos:
                continue
            with open(f, "rb") as fh:
                fh.seek(pos)
                data = fh.read(size - pos)
            st[0], st[2] = size, False
            lines = data.decode("utf-8", errors="replace").splitlines()
            if partial:
                lines = lines[1:]  # drop the cut first line
            when = time.strftime("%H:%M:%S")
            for line in lines[-MAX_LOG_LINES:]:
                if not line.strip():
                    continue
                prio = line_priority(line)
                if self.wanted(prio, line):
                    prefix = f"{when} [{unit.removesuffix('.service')}] " if len(self.files) > 1 else f"{when} "
                    self.append(prefix, line, prio)

    def read_out(self):
        if self.proc is None:
            return
        self.buf += bytes(self.proc.readAllStandardOutput())
        *lines, self.buf = self.buf.split(b"\n")
        for raw in lines:
            if not raw.strip():
                continue
            try:
                e = json.loads(raw)
            except ValueError:
                continue
            msg = e.get("MESSAGE", "")
            if isinstance(msg, list):  # journald sends non-UTF-8 messages as a byte array
                msg = bytes(msg).decode(errors="replace")
            try:
                when = time.strftime("%H:%M:%S", time.localtime(int(e.get("__REALTIME_TIMESTAMP", "0")) / 1e6))
            except ValueError:
                when = ""
            # USER_UNIT is set on systemd's own "Starting/Stopped" lines (which come from init.scope)
            unit = e.get("USER_UNIT") or e.get("_SYSTEMD_USER_UNIT") or e.get("SYSLOG_IDENTIFIER", "")
            prefix = f"{when} [{unit.removesuffix('.service')}] " if len(self.units) > 1 else f"{when} "
            try:
                prio = int(e.get("PRIORITY", 6))
            except ValueError:
                prio = 6
            self.append(prefix, msg, prio)

    def append(self, prefix, msg, prio):
        if not msg or self.paused:
            return
        bar = self.view.verticalScrollBar()
        at_bottom = bar.value() >= bar.maximum() - 4
        color = LEVEL_COLORS.get(prio)
        if prefix is None:
            prefix = ""
        if color:
            esc = (prefix + msg).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            self.view.appendHtml(f"<span style='color:{color}; white-space:pre'>{esc}</span>")
        else:
            self.view.appendPlainText(prefix + msg)
        if at_bottom:
            bar.setValue(bar.maximum())

    def toggle_pause(self):
        self.paused = not self.paused
        self.pause_btn.setText("Resume" if self.paused else "Pause")
        self.status.setText(("Paused: new lines are skipped.  " if self.paused else "") + "Following " + self.following())

    def showEvent(self, ev):
        if self.proc is None and not self.file_timer.isActive():
            self.restart()
        super().showEvent(ev)

    def closeEvent(self, ev):
        self.stop()
        ev.accept()


class CleanupDialog(QDialog):
    """Every clean-up setting as a number. Saved in cache/cleanup.json; the bot reads it at its next run."""
    UNITS = [("minutes", 1), ("hours", 60), ("days", 1440), ("weeks", 10080)]

    def __init__(self, parent, c):
        super().__init__(parent)
        self.setWindowTitle("Clean-up settings")
        form = QFormLayout(self)
        intro = QLabel("How long PRTS keeps the files it saves. 0 turns a rule off. "
                       "A setting in the bot's .env wins over these.")
        intro.setWordWrap(True)
        form.addRow(intro)
        self.after = self.spin(0, 10080, " min", "Never (only by age)", c["afterReplyMinutes"])
        form.addRow("Delete attachments after the reply:", self.after)
        row = QHBoxLayout()
        self.keep = self.spin(0, 100000, "", "Keep all", 0)
        self.unit = QComboBox()
        for name, mult in self.UNITS:
            self.unit.addItem(name, mult)
        minutes = c["inboxMinutes"]
        mult = next((m for _, m in reversed(self.UNITS) if minutes and minutes % m == 0), 1)
        self.unit.setCurrentIndex([m for _, m in self.UNITS].index(mult))
        self.keep.setValue(minutes // mult)
        row.addWidget(self.keep)
        row.addWidget(self.unit)
        form.addRow("Keep attachments at most:", row)
        self.chats = self.spin(0, 36500, " days", "Keep all", c["chatLogDays"])
        form.addRow("Delete saved chats after:", self.chats)
        self.logs = self.spin(0, 10000, " MB", "Never", c["logMaxMB"])
        form.addRow("Trim a log when it passes:", self.logs)
        self.every = self.spin(1, 1440, " min", "", c["sweepMinutes"])
        form.addRow("Run the clean-up every:", self.every)
        buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Ok | QDialogButtonBox.StandardButton.Cancel
                                   | QDialogButtonBox.StandardButton.RestoreDefaults)
        buttons.accepted.connect(self.accept)
        buttons.rejected.connect(self.reject)
        buttons.button(QDialogButtonBox.StandardButton.RestoreDefaults).clicked.connect(self.defaults)
        form.addRow(buttons)

    @staticmethod
    def spin(lo, hi, suffix, zero, value):
        b = QSpinBox()
        b.setRange(lo, hi)
        b.setSuffix(suffix)
        if zero:
            b.setSpecialValueText(zero)
        b.setValue(int(value))
        return b

    def defaults(self):
        d = CLEANUP_DEFAULTS
        self.after.setValue(d["afterReplyMinutes"])
        self.unit.setCurrentIndex(1)
        self.keep.setValue(d["inboxMinutes"] // 60)
        self.chats.setValue(d["chatLogDays"])
        self.logs.setValue(d["logMaxMB"])
        self.every.setValue(d["sweepMinutes"])

    def values(self):
        return {"afterReplyMinutes": self.after.value(), "inboxMinutes": self.keep.value() * self.unit.currentData(),
                "chatLogDays": self.chats.value(), "logMaxMB": self.logs.value(), "sweepMinutes": self.every.value()}


class Window(QWidget):
    def __init__(self, app):
        super().__init__()
        self.app = app
        self.setWindowTitle("PRTS Control")
        self.setWindowIcon(app_icon())
        outer = QVBoxLayout(self)
        grid = QGridLayout()
        grid.setHorizontalSpacing(14)
        self.rows = {}
        for r, s in enumerate(app.services):
            dot = QLabel()
            name = QLabel(f"<b>{s['label']}</b><br><span style='color:gray'>{s.get('detail', s['unit'])}</span>")
            name.setWordWrap(True)
            status = QLabel()
            btn = QPushButton()
            btn.setMinimumWidth(80)
            btn.clicked.connect(lambda _=False, s=s: app.toggle(s))
            login = QCheckBox("Start on login")
            login.clicked.connect(lambda checked, s=s: app.set_login(s, checked))
            logs = QPushButton("Logs")
            logs.setToolTip(f"Live log of {BACKEND.log_label(s)}")
            logs.clicked.connect(lambda _=False, s=s: app.show_logs([s]))
            logs.setEnabled(not WINDOWS or bool(log_files(s)))
            for c, w in enumerate((dot, name, status, btn, login, logs)):
                grid.addWidget(w, r, c)
            if s.get("terminal"):
                term = QPushButton("Terminal")
                term.setToolTip(s.get("terminal_hint", s["terminal"]))
                term.clicked.connect(lambda _=False, s=s: app.open_terminal(s))
                grid.addWidget(term, r, 6)
            self.rows[s["unit"]] = (dot, status, btn, login)
        # Terminal registry: which device runs PRTS (src/instance.ts), with Take over.
        r = len(app.services)
        self.reg_dot = QLabel()
        self.reg_name = QLabel()
        self.reg_name.setWordWrap(True)
        self.takeover = QPushButton("Take over")
        self.takeover.setToolTip(f"Run PRTS on {THIS_DEVICE}: the device running it now hands over within a minute and stops.")
        self.takeover.clicked.connect(app.take_over)
        grid.addWidget(self.reg_dot, r, 0)
        grid.addWidget(self.reg_name, r, 1, 1, 2)
        grid.addWidget(self.takeover, r, 3)
        r += 1
        self.backup_dot = QLabel()
        self.backup_name = QLabel()
        self.backup_name.setWordWrap(True)
        self.backup_now = QPushButton("Back up now")
        self.backup_now.setToolTip(BACKEND.backup_hint)
        self.backup_now.clicked.connect(app.backup_now)
        self.backup_login = QCheckBox("Nightly")
        self.backup_login.setToolTip(BACKEND.nightly_hint)
        self.backup_login.clicked.connect(app.set_backup_timer)
        backup_logs = QPushButton("Logs")
        backup_logs.setToolTip(f"Log of {BACKEND.log_label(BACKEND.backup_log_service())}")
        backup_logs.clicked.connect(lambda: app.show_logs([BACKEND.backup_log_service()]))
        self.backup_folder = QPushButton("Folder")
        self.backup_folder.setToolTip("Open the backup folder")
        self.backup_folder.clicked.connect(app.open_backup_folder)
        for c, w in enumerate((self.backup_dot, self.backup_name)):
            grid.addWidget(w, r, c)
        grid.addWidget(self.backup_now, r, 3)
        for c, w in ((4, self.backup_login), (5, backup_logs), (6, self.backup_folder)):
            grid.addWidget(w, r, c)
        # Clean-up: how long attachments and saved chats are kept (cache/cleanup.json).
        r += 1
        clean_dot = QLabel()
        clean_dot.setPixmap(dot_icon(GREEN, 18).pixmap(18, 18))
        self.clean_name = QLabel()
        self.clean_name.setWordWrap(True)
        self.inbox_keep = self.choice_box("Attachments", INBOX_CHOICES, "inboxMinutes",
                                          "Pictures and files people send PRTS (inbox). They are deleted 10 minutes after the reply,\n"
                                          "and at the latest after this time. Keep all turns both off.")
        self.chat_keep = self.choice_box("Saved chats", CHAT_CHOICES, "chatLogDays",
                                         "Narrator chats saved at each restart (logs/chat-logs, with the Discord messages).\n"
                                         "Deleted after this many days. Your story logs are never deleted.")
        grid.addWidget(clean_dot, r, 0)
        grid.addWidget(self.clean_name, r, 1, 1, 2)
        grid.addWidget(self.inbox_keep, r, 3, 1, 2)
        grid.addWidget(self.chat_keep, r, 5, 1, 2)
        r += 1
        custom = QPushButton("Custom...")
        custom.setToolTip("Type your own times: the wait after a reply, how long attachments and saved chats\n"
                          "are kept, how often the clean-up runs and when a log is trimmed")
        custom.clicked.connect(self.custom_cleanup)
        grid.addWidget(custom, r, 3)
        self.show_cleanup()
        grid.setColumnStretch(1, 1)
        outer.addLayout(grid)
        line = QFrame()
        line.setFrameShape(QFrame.Shape.HLine)
        outer.addWidget(line)
        self.notes = QLabel()
        self.notes.setWordWrap(True)
        outer.addWidget(self.notes)
        bar = QHBoxLayout()
        start_all = QPushButton("Start all")
        start_all.clicked.connect(app.start_all)
        stop_all = QPushButton("Stop all")
        stop_all.clicked.connect(app.stop_all)
        all_logs = QPushButton("All logs")
        all_logs.setToolTip("Every service's log in one live view")
        all_logs.clicked.connect(lambda: app.show_logs(app.services))
        bar.addWidget(start_all)
        bar.addWidget(stop_all)
        bar.addWidget(all_logs)
        bar.addStretch(1)
        close = QPushButton("Close")
        close.clicked.connect(self.hide)
        bar.addWidget(close)
        outer.addLayout(bar)
        self.setMinimumWidth(720)

    def choice_box(self, label, choices, key, tip):
        box = QComboBox()
        box.setToolTip(tip)
        box.setProperty("label", label)
        box.setProperty("choices", choices)
        box.activated.connect(lambda i, box=box, key=key: self.pick(box, key))
        return box

    def pick(self, box, key):
        value = box.currentData()
        if value is None:  # "Custom..."
            self.custom_cleanup()
            return
        try:
            write_cleanup(key, value)
        except OSError as e:
            QMessageBox.warning(self, "PRTS Control", f"Could not save the clean-up choice: {e}")
        self.show_cleanup()

    def show_cleanup(self):
        c = read_cleanup()
        for box, key in ((self.inbox_keep, "inboxMinutes"), (self.chat_keep, "chatLogDays")):
            label, choices = box.property("label"), list(box.property("choices"))
            value = c[key]
            if value not in [v for v, _ in choices]:
                # A value set by hand in cleanup.json: show it too.
                choices.append((value, span_text(value if key == "inboxMinutes" else value * 1440)))
            box.blockSignals(True)
            box.clear()
            for v, text in choices:
                box.addItem(f"{label}: {text}", v)
            box.addItem("Custom...", None)
            box.setCurrentIndex([v for v, _ in choices].index(value))
            box.blockSignals(False)
        self.clean_name.setText(f"<b>Clean-up</b><br><span style='color:gray'>{cleanup_summary(c)}</span>")

    def custom_cleanup(self):
        dlg = CleanupDialog(self, read_cleanup())
        if dlg.exec():
            try:
                write_cleanup(all_values=dlg.values())
            except OSError as e:
                QMessageBox.warning(self, "PRTS Control", f"Could not save the clean-up settings: {e}")
        self.show_cleanup()

    def refresh(self, states):
        notes = []
        for s in self.app.services:
            active, enabled = states[s["unit"]]
            text, color = STATE_TEXT.get(active, (active.capitalize(), GREY))
            dot, status, btn, login = self.rows[s["unit"]]
            dot.setPixmap(dot_icon(color, 18).pixmap(18, 18))
            status.setText(f"<span style='color:{color}'>{text}</span>")
            btn.setText("Stop" if active in ("active", "activating", "reloading") else "Start")
            btn.setEnabled(active != "deactivating" and (not WINDOWS or bool(s.get("start" if active not in ("active", "activating") else "stop"))))
            login.setChecked(enabled)
            if active in ("inactive", "failed") and s.get("when_off"):
                notes.append(f"<b>{s['label']} is off:</b> {s['when_off']}")
            if active == "failed":
                notes.append(f"<b>{s['label']} failed.</b> Press Start to try again, or Logs to see why.")
        summary, level = self.app.reg
        color = LEVEL_COLOR[level]
        self.reg_dot.setPixmap(dot_icon(color, 18).pixmap(18, 18))
        self.reg_name.setText(f"<b>Terminal registry</b><br><span style='color:{color if level == 'warn' else 'gray'}'>{summary}</span>")
        self.takeover.setEnabled(level == "warn")
        if level == "warn":
            notes.append(f"<b>{summary}.</b> Take over runs PRTS on {THIS_DEVICE} instead.")
        b = self.app.backup
        color = LEVEL_COLOR.get(b["level"], GREY)
        self.backup_dot.setPixmap(dot_icon(color, 18).pixmap(18, 18))
        self.backup_name.setText(f"<b>Backups</b><br><span style='color:{color if b['level'] in ('bad', 'warn') else 'gray'}'>{b['summary']}</span>")
        self.backup_now.setEnabled(b["installed"] and not b["running"])
        self.backup_login.setEnabled(b["installed"])
        self.backup_login.setChecked(b["enabled"])
        self.backup_folder.setEnabled(bool(b["dir"]))
        if b["level"] == "bad":
            notes.append("<b>The last backup failed.</b> Press Logs next to Backups to see why, then Back up now.")
        self.notes.setText("<br>".join(notes) or "All PRTS services are running.")
        self.adjustSize()

    def closeEvent(self, ev):
        # Closing the window keeps the tray icon running.
        ev.ignore()
        self.hide()


class Control:
    def __init__(self, qapp):
        self.qapp = qapp
        self.services = load_services()
        self.states = {}
        BACKEND.refresh()
        self.backup = BACKEND.backup_info()
        self.reg = ("checking...", "off")
        self.last_reg_level = None
        self.backup_tick = 0
        self.tray_color = GREY
        self.tray = QSystemTrayIcon(status_icon(GREY))
        self.tray.setToolTip("PRTS Control")
        self.menu = QMenu()
        self.actions = {}
        for s in self.services:
            a = QAction(s["label"], self.menu, checkable=True)
            a.triggered.connect(lambda _=False, s=s: self.toggle(s))
            self.menu.addAction(a)
            self.actions[s["unit"]] = a
        self.menu.addSeparator()
        self.menu.addAction("Start all", self.start_all)
        self.menu.addAction("Stop all", self.stop_all)
        self.menu.addSeparator()
        logs = self.menu.addMenu("Logs")
        logs.addAction("All services", lambda: self.show_logs(self.services))
        logs.addSeparator()
        for s in self.services:
            logs.addAction(s["label"], lambda s=s: self.show_logs([s]))
        for s in self.services:
            if s.get("terminal"):
                self.menu.addAction(f"{s['label']} terminal", lambda s=s: self.open_terminal(s))
        self.log_windows = {}
        self.menu.addSeparator()
        self.menu.addAction(f"Run PRTS on {THIS_DEVICE} (take over)", self.take_over)
        self.menu.addAction("Back up now", self.backup_now)
        self.menu.addAction("Open PRTS Control", self.show_window)
        self.menu.addAction("Quit (services keep running)", qapp.quit)
        self.tray.setContextMenu(self.menu)
        self.tray.activated.connect(self.on_activated)
        self.window = Window(self)
        self.timer = QTimer()
        self.timer.timeout.connect(self.refresh)
        self.timer.start(2000)
        self.refresh()
        self.tray.show()

    def on_activated(self, reason):
        if reason in (QSystemTrayIcon.ActivationReason.Trigger, QSystemTrayIcon.ActivationReason.DoubleClick):
            self.show_window()

    def show_window(self):
        self.window.refresh(self.states)
        self.window.show()
        self.window.raise_()
        self.window.activateWindow()

    def open_terminal(self, s):
        err = BACKEND.open_terminal(s)
        if err:
            QMessageBox.warning(None, "PRTS Control", err)

    def show_logs(self, services):
        services = [s for s in services if not WINDOWS or log_files(s)]
        if not services:
            QMessageBox.information(self.window, "PRTS Control", "No log file is set for this service (\"log\" in services.json).")
            return
        units = tuple(s["unit"] for s in services)
        w = self.log_windows.get(units)
        if w is None:
            title = "All services" if len(units) > 1 else services[0]["label"]
            w = self.log_windows[units] = LogWindow(list(services), title)
            w.setWindowIcon(app_icon())
        w.show()
        w.raise_()
        w.activateWindow()

    def refresh(self):
        BACKEND.refresh()
        self.states = {s["unit"]: BACKEND.state(s) for s in self.services}
        up = [s for s in self.services if self.states[s["unit"]][0] == "active"]
        busy = any(self.states[s["unit"]][0] in ("activating", "deactivating", "reloading") for s in self.services)
        bot = bot_service(self.services)
        self.reg = registry(bool(bot and self.states[bot["unit"]][0] == "active"))
        if self.reg[1] == "warn" and self.last_reg_level not in (None, "warn"):
            self.tray.showMessage("PRTS Control", self.reg[0], QSystemTrayIcon.MessageIcon.Warning, 8000)
        self.last_reg_level = self.reg[1]
        if busy:
            color = YELLOW
        elif len(up) == len(self.services):
            color = GREEN
        elif not up:
            color = RED
        else:
            color = YELLOW
        if self.reg[1] == "warn" and color == GREEN:
            color = YELLOW
        if color != self.tray_color:
            self.tray_color = color
            self.tray.setIcon(status_icon(color))
        lines = []
        for s in self.services:
            a, _ = self.states[s["unit"]]
            self.actions[s["unit"]].setChecked(a in ("active", "activating"))
            lines.append(f"{s['label']}: {STATE_TEXT.get(a, (a, None))[0]}")
        # The backup changes rarely: check it every 10 s, or every tick while it runs.
        self.backup_tick += 1
        if self.backup["running"] or self.backup_tick % 5 == 0:
            self.backup = BACKEND.backup_info()
        if self.backup["installed"]:
            lines.append(f"Backups: {self.backup['summary']}")
        lines.append(self.reg[0])
        self.tray.setToolTip("PRTS Control\n" + "\n".join(lines))
        if self.window.isVisible():
            self.window.refresh(self.states)

    def is_on(self, s):
        return self.states.get(s["unit"], ("inactive", False))[0] in ("active", "activating", "reloading")

    def confirm(self, text):
        box = QMessageBox(QMessageBox.Icon.Warning, "PRTS Control", text,
                          QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No)
        box.setDefaultButton(QMessageBox.StandardButton.No)
        return box.exec() == QMessageBox.StandardButton.Yes

    def toggle(self, s):
        if self.is_on(s):
            if s.get("confirm_stop") and not self.confirm(f"Stop {s['label']}?\n\n{s.get('when_off', '')}"):
                self.refresh()
                return
            BACKEND.act("stop", s)
        else:
            BACKEND.act("start", s)
        QTimer.singleShot(300, self.refresh)
        if not self.window.isVisible():
            self.tray.showMessage("PRTS Control", f"{s['label']}: {'stopping' if self.is_on(s) else 'starting'}...",
                                  QSystemTrayIcon.MessageIcon.Information, 2500)

    def start_all(self):
        for s in self.services:
            if not WINDOWS or not self.is_on(s):
                BACKEND.act("start", s)
        QTimer.singleShot(300, self.refresh)

    def stop_all(self):
        if not self.confirm("Stop all PRTS services?\n\nPRTS goes offline on Discord and the local model stops."):
            return
        for s in reversed(self.services):
            BACKEND.act("stop", s)
        QTimer.singleShot(300, self.refresh)

    def take_over(self):
        if not self.confirm(f"Run PRTS on {THIS_DEVICE}?\n\nThe device running it now hands over at its next check-in "
                            "(within a minute) and stops."):
            return
        BACKEND.take_over()
        QTimer.singleShot(1000, self.refresh)

    def backup_now(self):
        if not self.backup["installed"]:
            QMessageBox.information(self.window, "PRTS Control", f"The backup is {self.backup['summary']}.")
            return
        BACKEND.backup_now()
        QTimer.singleShot(500, self.refresh_backup)

    def refresh_backup(self):
        self.backup = BACKEND.backup_info()
        self.refresh()

    def set_backup_timer(self, on):
        code, out = BACKEND.set_backup_timer(on)
        if code != 0:
            QMessageBox.warning(self.window, "PRTS Control", f"Could not change the nightly backup:\n{out}")
        self.refresh_backup()

    def open_backup_folder(self):
        if self.backup.get("dir"):
            BACKEND.open_folder(self.backup["dir"])

    def set_login(self, s, on):
        code, out = BACKEND.set_login(s, on)
        if code != 0:
            QMessageBox.warning(self.window, "PRTS Control", f"Could not change {s['label']}:\n{out}")
        self.refresh()


def main():
    if WINDOWS and os.name == "nt":
        # Its own taskbar identity, so Windows shows the PRTS icon instead of Python's.
        try:
            import ctypes
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("PRTS.Control")
        except (AttributeError, OSError):
            pass
    qapp = QApplication(sys.argv)
    qapp.setApplicationName("PRTS Control")
    qapp.setDesktopFileName("prts-control")
    qapp.setWindowIcon(app_icon())
    qapp.setQuitOnLastWindowClosed(False)
    lock = QLockFile(QDir.tempPath() + "/prts-control.lock")
    if not lock.tryLock(100):
        # Already running: nothing to do (the tray icon is there).
        return 0
    if not QSystemTrayIcon.isSystemTrayAvailable():
        print("No system tray found; opening the window only.", file=sys.stderr)
    ctl = Control(qapp)
    if "--show" in sys.argv or not QSystemTrayIcon.isSystemTrayAvailable():
        ctl.show_window()
    return qapp.exec()


if __name__ == "__main__":
    sys.exit(main())
