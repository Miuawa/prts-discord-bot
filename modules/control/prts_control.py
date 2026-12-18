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


# ─────────────────────── Model: which backends answer, in order ───────────────────────
# One "Model" row stands for every way PRTS can get a reply. The order and the switched-on
# backends go to cache/models.json, which the bot re-reads at its next message
# (src/ai/routes.ts): the first backend that is available answers, and when its call fails
# the next one answers the same message. Keys never go in that file, only the name of the
# .env variable that holds one.
MODELS_FILE = Path(os.environ["PRTS_MODELS_FILE"]) if os.environ.get("PRTS_MODELS_FILE") else CACHE_DIR / "models.json"
ROUTES = {
    "claude-code": ("Claude narrator", "The Claude Code session (Pro/Max plan). This row starts and stops it."),
    "local": ("Local model", "llama-server on this PC (LLAMA_MODEL in .env), or any OpenAI-style server you run. "
                             "This row starts and stops llama-server."),
    "api": ("Hosted API", "Any OpenAI-compatible service: OpenRouter, OpenAI, a server on another PC..."),
    "anthropic": ("Anthropic API", "Claude through the Anthropic API, paid per use."),
}
ROUTE_ALIASES = {"claude": "claude-code", "narrator": "claude-code", "openai-compatible": "local", "openai": "local",
                 "llama": "local", "remote": "api", "openrouter": "api"}
# services.json rows that belong to the Model row ("backend" in services.json, else by unit name).
SERVICE_ROUTE = {"llama-server": "local", "prts-narrator": "claude-code"}
KEY_DEFAULT = {"api": "PRTS_REMOTE_API_KEY", "anthropic": "ANTHROPIC_API_KEY"}
ENV_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def service_route(s):
    r = s.get("backend") or SERVICE_ROUTE.get(s["unit"].removesuffix(".service"))
    return r if r in ROUTES else None


def route_id(name):
    n = str(name).strip().lower()
    n = ROUTE_ALIASES.get(n, n)
    return n if n in ROUTES else None


def bot_env():
    """The bot's settings as it reads them: the environment, then the repo's .env, then the Discord
    state folder's .env (src/env.ts). Only read for non-secret values and to see whether a key is set."""
    out = {}
    state = Path(os.environ.get("DISCORD_STATE_DIR", Path.home() / ".claude" / "channels" / "discord"))
    for f in (Path(os.environ.get("PRTS_ENV_FILE", ROOT / ".env")), state / ".env"):
        try:
            lines = f.read_text(encoding="utf-8-sig").splitlines()
        except OSError:
            continue
        for line in lines:
            m = re.match(r"^\s*(\w+)\s*=\s*(.*?)\s*$", line)
            if m and m.group(1) not in out:
                out[m.group(1)] = re.sub(r"^(['\"])(.*)\1$", r"\2", m.group(2))
    return {**out, **{k: v for k, v in os.environ.items() if k.startswith(("PRTS_", "ANTHROPIC_")) or k in out}}


def env_order(env):
    """The order the bot uses without cache/models.json: PRTS_BACKENDS, else PRTS_BACKEND."""
    listed = [route_id(x) for x in env.get("PRTS_BACKENDS", "").split(",") if x.strip()]
    listed = list(dict.fromkeys(x for x in listed if x))
    if listed:
        return listed
    backend = route_id(env.get("PRTS_BACKEND", "") or "claude-code")
    fallback = "anthropic" if env.get("PRTS_AUTO_FALLBACK", "").strip().lower() == "anthropic" else "local"
    if env.get("PRTS_BACKEND", "").strip().lower() == "auto":
        return ["claude-code", fallback]
    return [backend or "claude-code"]


def read_models():
    """Every backend in priority order: [{"id", "on", "base_url", "model", "key_env"}], the off ones last."""
    f = read_json(MODELS_FILE)
    entries = []
    if isinstance(f, dict) and isinstance(f.get("backends"), list):
        for b in f["backends"]:
            rid = route_id(b.get("id", "")) if isinstance(b, dict) else None
            if rid and rid not in [e["id"] for e in entries]:
                key = str(b.get("key_env") or "").strip()
                entries.append({"id": rid, "on": b.get("on") is not False,
                                "base_url": str(b.get("base_url") or "").strip(), "model": str(b.get("model") or "").strip(),
                                "key_env": key if ENV_NAME.match(key) else ""})
    else:
        entries = [{"id": rid, "on": True, "base_url": "", "model": "", "key_env": ""} for rid in env_order(bot_env())]
    for rid in ROUTES:
        if rid not in [e["id"] for e in entries]:
            entries.append({"id": rid, "on": False, "base_url": "", "model": "", "key_env": ""})
    return entries


def write_models(entries):
    out = []
    for e in entries:
        d = {"id": e["id"], "on": bool(e["on"])}
        for k in ("base_url", "model", "key_env"):
            if e.get(k):
                d[k] = e[k]
        out.append(d)
    MODELS_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = MODELS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps({"_comment": "Written by PRTS Control (Model > Backends). The bot answers with the first "
                                           "switched-on backend that works. Keys stay in .env: key_env names the variable.",
                               "backends": out}, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, MODELS_FILE)


def route_check(e, env=None):
    """(ready, short note) for a backend that needs no process: is it set up?"""
    env = bot_env() if env is None else env
    if e["id"] == "api":
        url = e["base_url"] or env.get("PRTS_REMOTE_BASE_URL", "")
        key = e["key_env"] or KEY_DEFAULT["api"]
        if not url:
            return False, "no server URL"
        host = re.sub(r"^\w+://", "", url).split("/")[0]
        return True, f"{host} · {'key set' if env.get(key) else 'no key'}"
    if e["id"] == "anthropic":
        key = e["key_env"] or KEY_DEFAULT["anthropic"]
        return (True, "key set") if env.get(key) else (False, f"no API key ({key})")
    return True, ""


def models_summary(entries=None, sep=" → "):
    entries = read_models() if entries is None else entries
    on = [ROUTES[e["id"]][0] for e in entries if e["on"]]
    return sep.join(on) if on else "no backend switched on"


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
        """Brings the service's console window (its window title, 'terminal' in services.json) to the front."""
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
    print(f"{'Model':<16} {'cache/models.json':<24} {models_summary(sep=' > ')}")  # plain ASCII: a Windows console may not print arrows


if __name__ == "__main__" and "--status" in sys.argv:
    print_status()
    sys.exit(0)

try:
    from PyQt6.QtCore import Qt, QTimer, QLockFile, QDir, QProcess, QPointF
    from PyQt6.QtGui import QIcon, QPixmap, QPainter, QColor, QAction, QFontDatabase, QFont, QPen, QPolygonF
    from PyQt6.QtWidgets import (QApplication, QSystemTrayIcon, QMenu, QWidget, QLabel, QPushButton,
                                 QCheckBox, QGridLayout, QVBoxLayout, QHBoxLayout, QMessageBox, QFrame,
                                 QPlainTextEdit, QComboBox, QLineEdit, QDialog, QFormLayout,
                                 QSpinBox, QDialogButtonBox, QRadioButton, QListWidget,
                                 QListWidgetItem, QAbstractItemView)
except ImportError:
    try:
        from PySide6.QtCore import Qt, QTimer, QLockFile, QDir, QProcess, QPointF
        from PySide6.QtGui import QIcon, QPixmap, QPainter, QColor, QAction, QFontDatabase, QFont, QPen, QPolygonF
        from PySide6.QtWidgets import (QApplication, QSystemTrayIcon, QMenu, QWidget, QLabel, QPushButton,
                                       QCheckBox, QGridLayout, QVBoxLayout, QHBoxLayout, QMessageBox, QFrame,
                                       QPlainTextEdit, QComboBox, QLineEdit, QDialog, QFormLayout,
                                 QSpinBox, QDialogButtonBox, QRadioButton, QListWidget,
                                 QListWidgetItem, QAbstractItemView)
    except ImportError:
        if WINDOWS:
            msg = ("PRTS Control needs PyQt6, and this Python can't load it:\n" + sys.executable + "\n\nInstall it with:\n\n"
                   "  py -m pip install --user PyQt6\n\nor run modules\\control\\windows\\install.ps1.")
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


# ───────────────────────────── The PRTS look ─────────────────────────────
# The same colours as the bot's cards (src/theme.ts): PRTS red, the glow of its mainframe's
# diamond in the Abyss (arknights.wiki.gg/wiki/PRTS), for everything that runs normally;
# amber only for warnings, changes and failures; grey for what is off. Near-black panels and
# a terminal-black log view, after the AMa-10 terminal palette the bot also uses.
RED, AMBER, GREY = "#e0383e", "#f2a33a", "#6a6a6a"
BG, PANEL, LINE, TEXT, DIM, TERM_BG = "#0b0b0d", "#131316", "#2a2a30", "#e8e8e8", "#8a8a90", "#050505"
STATE_TEXT = {"active": ("Running", RED), "activating": ("Starting", AMBER), "reloading": ("Starting", AMBER),
              "deactivating": ("Stopping", AMBER), "inactive": ("Off", GREY), "failed": ("Failed", AMBER),
              "unknown": ("Checking", GREY)}
LIT_STATES = ("active", "activating", "reloading", "failed")
LEVEL_COLOR = {"ok": RED, "busy": AMBER, "warn": AMBER, "bad": AMBER, "off": GREY}
FOOTER = "Primitive Rhodes Island Terminal Service"
# Bahnschrift (Windows 10+) is closest to the game's narrow DIN-like UI type; the rest are fallbacks.
FONT_FAMILIES = ["Bahnschrift", "Barlow", "Noto Sans", "DejaVu Sans", "Segoe UI"]

STYLE = f"""
QWidget {{ background: {BG}; color: {TEXT}; }}
QLabel {{ background: transparent; }}
QToolTip {{ background: {PANEL}; color: {TEXT}; border: 1px solid {RED}; padding: 4px; }}
QFrame#panel {{ background: {PANEL}; border: 1px solid {LINE}; }}
QFrame#panel QLabel, QFrame#panel QCheckBox {{ background: transparent; }}
QFrame#redline {{ background: {RED}; border: none; max-height: 2px; min-height: 2px; }}
QFrame#hline {{ background: {LINE}; border: none; max-height: 1px; min-height: 1px; }}
QLabel#section {{ color: {RED}; border-left: 3px solid {RED}; padding-left: 7px; font-weight: 600; }}
QLabel#kicker {{ color: {RED}; font-weight: 600; }}
QLabel#dim, QLabel#footer {{ color: {DIM}; }}
QLabel#greeting {{ font-size: 17pt; font-weight: 600; }}
QLabel#badge {{ border: 1px solid; padding: 1px 7px; font-weight: 600; }}
QPushButton {{ background: #18181c; border: 1px solid #3a3a42; padding: 5px 14px; color: {TEXT}; }}
QPushButton:hover {{ border-color: {RED}; }}
QPushButton:pressed {{ background: {RED}; color: {BG}; }}
QPushButton:disabled {{ color: #4e4e56; border-color: #24242a; background: #111114; }}
QPushButton[role="primary"] {{ background: {RED}; border-color: {RED}; color: #ffffff; font-weight: 600; }}
QPushButton[role="primary"]:hover {{ background: #f04a50; }}
QPushButton[role="primary"]:disabled {{ background: #3a1a1c; border-color: #3a1a1c; color: #7a5a5c; }}
QCheckBox {{ background: transparent; spacing: 6px; }}
QCheckBox::indicator {{ width: 11px; height: 11px; border: 1px solid #55555e; background: {BG}; }}
QCheckBox::indicator:hover {{ border-color: {RED}; }}
QCheckBox::indicator:checked {{ background: {RED}; border-color: {RED}; }}
QCheckBox:disabled {{ color: #4e4e56; }}
QRadioButton {{ background: transparent; spacing: 6px; }}
QRadioButton::indicator {{ width: 9px; height: 9px; border: 1px solid #55555e; border-radius: 5px; background: {BG}; }}
QRadioButton::indicator:hover {{ border-color: {RED}; }}
QRadioButton::indicator:checked {{ background: {RED}; border-color: {RED}; }}
QComboBox, QLineEdit, QSpinBox {{ background: #18181c; border: 1px solid #3a3a42; padding: 4px 8px; color: {TEXT};
    selection-background-color: {RED}; }}
QComboBox:hover, QLineEdit:focus, QSpinBox:focus {{ border-color: {RED}; }}
QComboBox QAbstractItemView {{ background: {PANEL}; border: 1px solid {LINE}; selection-background-color: {RED};
    selection-color: #ffffff; outline: none; }}
QPlainTextEdit {{ background: {TERM_BG}; color: {TEXT}; border: 1px solid {LINE}; selection-background-color: {RED}; }}
QScrollBar:vertical, QScrollBar:horizontal {{ background: {TERM_BG}; border: none; width: 10px; height: 10px; }}
QScrollBar::handle {{ background: #2e2e34; min-height: 24px; min-width: 24px; }}
QScrollBar::handle:hover {{ background: {RED}; }}
QScrollBar::add-line, QScrollBar::sub-line {{ width: 0; height: 0; }}
QScrollBar::add-page, QScrollBar::sub-page {{ background: none; }}
QMenu {{ background: {PANEL}; border: 1px solid {LINE}; padding: 4px; font-family: "{FONT_FAMILIES[0]}"; }}
QMenu::item {{ padding: 5px 22px 5px 22px; }}
QMenu::item:selected {{ background: {RED}; color: #ffffff; }}
QMenu::item:disabled {{ color: {DIM}; }}
QMenu::separator {{ height: 1px; background: {LINE}; margin: 4px 8px; }}
QMenu::indicator:checked {{ background: {RED}; border: 1px solid {RED}; width: 8px; height: 8px; }}
QMenu::indicator:unchecked {{ border: 1px solid #55555e; width: 8px; height: 8px; }}
QMessageBox, QDialog {{ background: {BG}; }}
QListWidget {{ background: {PANEL}; border: 1px solid {LINE}; outline: none; padding: 2px; }}
QListWidget::item {{ padding: 6px 6px; border-left: 3px solid transparent; }}
QListWidget::item:selected {{ background: #1e1e23; color: {TEXT}; border-left: 3px solid {RED}; }}
QListWidget::indicator {{ width: 11px; height: 11px; border: 1px solid #55555e; background: {BG}; }}
QListWidget::indicator:checked {{ background: {RED}; border-color: {RED}; }}
"""


# The look: "prts" (the PRTS theme above) or "system" (the normal windows of this desktop).
THEMES = [("prts", "PRTS"), ("system", "System (normal windows)")]
THEME = {"name": "prts", "style": None, "font": None, "palette": None, "dark": True}
# The System look uses Windows 11's own status colours (Fluent "success", "caution", neutral):
# a green dot for running, yellow for changing or warnings, grey for off. Light and dark mode differ.
SYSTEM_COLORS = {True: {RED: "#6ccb5f", AMBER: "#fce100", GREY: "#9a9a9a"},
                 False: {RED: "#0f7b0f", AMBER: "#9d5d00", GREY: "#8a8a8a"}}
# Only the panels change in the System look; everything else is drawn by the desktop's own style.
SYSTEM_STYLE = """
QFrame#panel { background: palette(base); border: 1px solid palette(midlight); border-radius: 8px; }
QFrame#panel QLabel, QFrame#panel QCheckBox { background: transparent; }
QFrame#hline { background: palette(midlight); border: none; max-height: 1px; min-height: 1px; }
"""


def system_look():
    return THEME["name"] == "system"


def tc(color):
    """A status colour in the current look: PRTS red/amber/grey, or Windows' green/yellow/grey."""
    return SYSTEM_COLORS[THEME["dark"]].get(color, color) if system_look() else color


def ui_font(size=None, bold=False, spacing=None):
    if THEME["name"] == "system" and THEME["font"] is not None:
        f = QFont(THEME["font"])
    else:
        f = QFont()
        f.setFamilies(FONT_FAMILIES)
    if size:
        f.setPointSizeF(size)
    f.setBold(bold)
    if spacing:
        f.setLetterSpacing(QFont.SpacingType.AbsoluteSpacing, spacing)
    return f


def dark_titlebar(widget):
    """Windows 10/11: a dark title bar to match the window (DWMWA_USE_IMMERSIVE_DARK_MODE)."""
    if os.name != "nt" or THEME["name"] != "prts":
        return
    try:
        import ctypes
        on = ctypes.c_int(1)
        for attr in (20, 19):  # 20 since Windows 10 20H1, 19 before
            if ctypes.windll.dwmapi.DwmSetWindowAttribute(int(widget.winId()), attr, ctypes.byref(on), ctypes.sizeof(on)) == 0:
                break
    except (AttributeError, OSError):
        pass


def diamond_pixmap(color, size=64, lit=True):
    """The PRTS mark: a hollow diamond, with a core and a soft glow when lit (its mainframe's
    red diamond, arknights.wiki.gg/wiki/PRTS); just the grey outline when off."""
    pm = QPixmap(size, size)
    pm.fill(Qt.GlobalColor.transparent)
    p = QPainter(pm)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    c = QColor(color)
    h = size / 2

    def diamond(r):
        return QPolygonF([QPointF(h, h - r), QPointF(h + r, h), QPointF(h, h + r), QPointF(h - r, h)])

    if lit:
        glow = QColor(c)
        glow.setAlpha(55)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(glow)
        p.drawPolygon(diamond(h))
    pen = QPen(c, max(1.4, size / 10))
    pen.setJoinStyle(Qt.PenJoinStyle.MiterJoin)
    p.setPen(pen)
    p.setBrush(Qt.BrushStyle.NoBrush)
    p.drawPolygon(diamond(size * 0.34))
    if lit:
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(c)
        p.drawPolygon(diamond(size * 0.12))
    p.end()
    return pm


def round_dot_pixmap(color, size=64, lit=True):
    """The System look's status mark: a filled dot, or a grey ring when off (like Windows' own)."""
    pm = QPixmap(size, size)
    pm.fill(Qt.GlobalColor.transparent)
    p = QPainter(pm)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    c = QColor(tc(color))
    r = size * 0.30
    if lit:
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(c)
    else:
        p.setPen(QPen(c, max(1.2, size / 14)))
        p.setBrush(Qt.BrushStyle.NoBrush)
    p.drawEllipse(QPointF(size / 2, size / 2), r, r)
    p.end()
    return pm


def mark_pixmap(color, size=64, lit=True):
    return round_dot_pixmap(color, size, lit) if system_look() else diamond_pixmap(color, size, lit)


def dot_icon(color, size=64, lit=True):
    return QIcon(mark_pixmap(color, size, lit))


def row_pixmap(color, lit=True, size=18):
    """A sharp diamond for a window row (drawn at twice the size for high-DPI screens)."""
    pm = mark_pixmap(color, size * 2, lit)
    pm.setDevicePixelRatio(2.0)
    return pm


def logo_pixmap(size):
    if not LOGO.is_file():
        return None
    pm = QPixmap(str(LOGO))
    if pm.isNull():
        return None
    return pm.scaled(size, size, Qt.AspectRatioMode.KeepAspectRatio, Qt.TransformationMode.SmoothTransformation)


def app_icon():
    """The logo if there is one, else the PRTS diamond."""
    pm = logo_pixmap(256)
    return QIcon(pm) if pm else dot_icon(RED)


def status_icon(color, size=64, lit=True):
    """The logo with a status diamond in its lower right corner, or just the diamond without a logo."""
    logo = logo_pixmap(size)
    if logo is None:
        return dot_icon(color, size, lit)
    pm = QPixmap(size, size)
    pm.fill(Qt.GlobalColor.transparent)
    p = QPainter(pm)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.drawPixmap((size - logo.width()) // 2, (size - logo.height()) // 2, logo)
    d = size * 9 // 16
    h = d / 2
    x0, y0 = size - d, size - d
    p.setPen(Qt.PenStyle.NoPen)
    if system_look():
        # A status dot on a ring of the taskbar's colour, like Windows' own badges.
        p.setBrush(QColor("#202020" if THEME["dark"] else "#f3f3f3"))
        p.drawEllipse(QPointF(x0 + h, y0 + h), d * 0.40, d * 0.40)
        p.drawPixmap(x0, y0, round_dot_pixmap(color, d, True if lit else False))
    else:
        p.setBrush(QColor(BG))
        p.drawPolygon(QPolygonF([QPointF(x0 + h, y0), QPointF(x0 + d, y0 + h), QPointF(x0 + h, y0 + d), QPointF(x0, y0 + h)]))
        p.drawPixmap(x0, y0, diamond_pixmap(color, d, lit))
    p.end()
    return QIcon(pm)


SETTINGS_FILE = CONFIG_HOME / "prts-control" / "settings.json"
ACCOUNT = "@account"  # "name" value: use the name of whoever is signed in to this computer


def account_name():
    """The signed-in user's display name (Windows: the account's full name; Linux: the GECOS name), else the login name."""
    import getpass
    try:
        if os.name == "nt":
            import ctypes
            size = ctypes.c_ulong(256)
            buf = ctypes.create_unicode_buffer(256)
            if ctypes.windll.secur32.GetUserNameExW(3, buf, ctypes.byref(size)) and buf.value.strip():  # NameDisplay
                return buf.value.strip()
        else:
            import pwd
            full = pwd.getpwuid(os.getuid()).pw_gecos.split(",")[0].strip()
            if full:
                return full
    except Exception:  # noqa: any failure falls back to the login name
        pass
    try:
        return getpass.getuser()
    except Exception:  # noqa
        return "Doctor"


def name_setting():
    """The saved choice: "Doctor" (default), ACCOUNT, or a name the user typed."""
    name = os.environ.get("PRTS_CONTROL_NAME")
    if not name:
        cfg = read_json(SETTINGS_FILE)
        name = cfg.get("name") if isinstance(cfg, dict) else None
    return str(name).strip() if name and str(name).strip() else "Doctor"


def owner_name():
    """Who PRTS greets: PRTS_CONTROL_NAME, or "name" in prts-control/settings.json, else "Doctor"."""
    name = name_setting()
    return account_name() if name == ACCOUNT else name


def theme_setting():
    """The saved look: PRTS_CONTROL_THEME, or "theme" in prts-control/settings.json, else "prts"."""
    name = os.environ.get("PRTS_CONTROL_THEME") or (read_json(SETTINGS_FILE) or {}).get("theme")
    return name if name in dict(THEMES) else "prts"


def apply_theme(qapp, name):
    """Switches the whole app between the PRTS theme and the desktop's own look."""
    if THEME["style"] is None:  # remember the desktop's own look before changing anything
        THEME["style"], THEME["font"], THEME["palette"] = qapp.style().name(), QFont(qapp.font()), qapp.palette()
    THEME["name"] = name if name in dict(THEMES) else "prts"
    if THEME["name"] == "prts":
        qapp.setStyle("Fusion")  # the same look on Windows and Linux, styled by STYLE
        qapp.setPalette(qapp.style().standardPalette())
        qapp.setFont(ui_font(10))
        qapp.setFont(ui_font(10), "QMenu")
        qapp.setStyleSheet(STYLE)
    else:
        qapp.setStyleSheet("")
        qapp.setStyle(THEME["style"])
        qapp.setPalette(THEME["palette"])
        qapp.setFont(THEME["font"])
        qapp.setFont(THEME["font"], "QMenu")
        THEME["dark"] = qapp.palette().window().color().lightness() < 128
        qapp.setStyleSheet(SYSTEM_STYLE)


def save_setting(key, value):
    cfg = read_json(SETTINGS_FILE)
    cfg = cfg if isinstance(cfg, dict) else {}
    cfg[key] = value
    SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = SETTINGS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(cfg, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, SETTINGS_FILE)


def save_name(name):
    save_setting("name", name)


def greeting(name):
    """PRTS's own greetings: "Good morning/afternoon, Dr. {nickname}." and "Welcome home, Doctor." (EN story text)."""
    hour = time.localtime().tm_hour
    if 5 <= hour < 12:
        return f"Good morning, {name}."
    if 12 <= hour < 18:
        return f"Good afternoon, {name}."
    return f"Welcome home, {name}."


LEVELS = [("Everything", None), ("Warnings and errors", "warning"), ("Errors only", "err")]
# Log lines: errors in amber (red is PRTS's normal colour here, as on the bot's cards), warnings in a muted amber.
LEVEL_COLORS = {0: AMBER, 1: AMBER, 2: AMBER, 3: AMBER, 4: "#bfa57a"}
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
        self.setWindowTitle(f"PRTS · Logs · {title}")
        self.proc = None
        self.buf = b""
        self.paused = False
        self.files = {}  # Windows: path -> (read position, unit)
        self.file_timer = QTimer(self)
        self.file_timer.timeout.connect(self.read_files)
        outer = QVBoxLayout(self)
        outer.setContentsMargins(14, 12, 14, 10)
        head = dialog_heading(f"PRTS · LOGS · {title.upper()}", f"Logs: {title}")
        outer.addWidget(head)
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
        # The narrator's live Claude Code screen sits with its logs (services.json "terminal").
        for s in services:
            if s.get("terminal"):
                term = QPushButton(f"Open {s['label']} terminal")
                term.setToolTip(s.get("terminal_hint", s["terminal"]))
                term.clicked.connect(lambda _=False, s=s: self.open_terminal(s))
                bar.addWidget(term)
        bar.setStretchFactor(self.filter, 1)
        outer.addLayout(bar)
        self.view = QPlainTextEdit()
        self.view.setReadOnly(True)
        self.view.setMaximumBlockCount(MAX_LOG_LINES)
        self.view.setLineWrapMode(QPlainTextEdit.LineWrapMode.NoWrap)
        mono = QFontDatabase.systemFont(QFontDatabase.SystemFont.FixedFont)
        mono.setFamilies(["Cascadia Mono", "JetBrains Mono", "Consolas", "DejaVu Sans Mono", mono.family()])
        self.view.setFont(mono)
        outer.addWidget(self.view)
        self.status = QLabel()
        self.status.setObjectName("dim")
        self.status.setWordWrap(True)
        outer.addWidget(self.status)
        self.resize(1000, 560)

    def following(self):
        return ", ".join(BACKEND.log_label(s) for s in self.services)

    def open_terminal(self, s):
        err = BACKEND.open_terminal(s)
        if err:
            QMessageBox.warning(self, "PRTS Control", err)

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
            self.status.setText(f"Real-time logging activated: {self.following()}  (journalctl --user)")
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
            self.status.setText(f"Real-time logging activated: {self.following()}")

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
            esc_p = prefix.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            esc_m = msg.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            self.view.appendHtml(f"<span style='white-space:pre'><span style='color:{GREY}'>{esc_p}</span>"
                                 f"<span style='color:{TEXT}'>{esc_m}</span></span>")
        if at_bottom:
            bar.setValue(bar.maximum())

    def toggle_pause(self):
        self.paused = not self.paused
        self.pause_btn.setText("Resume" if self.paused else "Pause")
        self.status.setText(("Paused: new lines are skipped. " if self.paused else "Real-time logging activated: ") + self.following())

    def showEvent(self, ev):
        dark_titlebar(self)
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
        self.setWindowTitle("PRTS · Clean-up settings")
        form = QFormLayout(self)
        head = dialog_heading("PRTS · CLEAN-UP SETTINGS", "Clean-up settings")
        form.addRow(head)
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


class SettingsDialog(QDialog):
    """PRTS Control's settings: how PRTS addresses you (Doctor, your account name, or a name you
    type) and the look (the PRTS theme or the desktop's normal windows)."""

    def __init__(self, parent):
        super().__init__(parent)
        self.setWindowTitle("PRTS · Settings")
        lay = QVBoxLayout(self)
        lay.setSpacing(8)
        head = dialog_heading("PRTS · SETTINGS", "Settings")
        lay.addWidget(head)
        lay.addWidget(section_label("Name"))
        intro = QLabel("How should PRTS address you?")
        lay.addWidget(intro)
        current = name_setting()
        self.doctor = QRadioButton("Doctor (as in the game)")
        self.account = QRadioButton(f"My account name ({account_name()})")
        self.custom = QRadioButton("This name:")
        self.text = QLineEdit(current if current not in ("Doctor", ACCOUNT) else "")
        self.text.setPlaceholderText("for example Amiya")
        self.text.textEdited.connect(lambda _: self.custom.setChecked(True))
        {"Doctor": self.doctor, ACCOUNT: self.account}.get(current, self.custom).setChecked(True)
        names = QWidget()  # its own widget, so these radios and the Look ones are separate choices
        nl = QVBoxLayout(names)
        nl.setContentsMargins(0, 0, 0, 0)
        nl.addWidget(self.doctor)
        nl.addWidget(self.account)
        row = QHBoxLayout()
        row.addWidget(self.custom)
        row.addWidget(self.text, 1)
        nl.addLayout(row)
        lay.addWidget(names)
        if os.environ.get("PRTS_CONTROL_NAME"):
            note = QLabel("PRTS_CONTROL_NAME is set, so it wins over this choice.")
            note.setObjectName("dim")
            lay.addWidget(note)
        lay.addSpacing(6)
        lay.addWidget(section_label("Look"))
        self.looks = {}
        group = QWidget()
        gl = QVBoxLayout(group)
        gl.setContentsMargins(0, 0, 0, 0)
        for key, text in THEMES:
            b = QRadioButton({"prts": "PRTS (dark, PRTS red, the game's style)",
                              "system": "System (the normal windows of this computer)"}.get(key, text))
            b.setChecked(key == THEME["name"])
            gl.addWidget(b)
            self.looks[key] = b
        lay.addWidget(group)
        if os.environ.get("PRTS_CONTROL_THEME"):
            note = QLabel("PRTS_CONTROL_THEME is set, so it wins over this choice at the next start.")
            note.setObjectName("dim")
            lay.addWidget(note)
        buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Ok | QDialogButtonBox.StandardButton.Cancel)
        buttons.accepted.connect(self.accept)
        buttons.rejected.connect(self.reject)
        lay.addWidget(buttons)
        self.setMinimumWidth(380)

    def value(self):
        if self.account.isChecked():
            return ACCOUNT
        if self.custom.isChecked() and self.text.text().strip():
            return self.text.text().strip()[:40]
        return "Doctor"

    def look(self):
        return next((k for k, b in self.looks.items() if b.isChecked()), THEME["name"])

    def showEvent(self, ev):
        dark_titlebar(self)
        super().showEvent(ev)


class ModelDialog(QDialog):
    """The Model row's backends: which ones answer, in which order, and where each one is."""

    def __init__(self, parent, states_text):
        super().__init__(parent)
        self.setWindowTitle("PRTS · Model")
        self.env = bot_env()
        self.entries = {e["id"]: dict(e) for e in read_models()}
        self.states_text = states_text  # route id -> what its process is doing ("running", "off")
        self.current = None
        lay = QVBoxLayout(self)
        lay.setContentsMargins(16, 14, 16, 12)
        head = dialog_heading("PRTS · MODEL", "Model backends")
        lay.addWidget(head)
        intro = QLabel("Who answers /prts, in order. PRTS uses the first switched-on backend that is available; "
                       "if it fails, the next one answers the same message. Drag to reorder, or use Up and Down.")
        intro.setWordWrap(True)
        lay.addWidget(intro)
        body = QHBoxLayout()
        left = QVBoxLayout()
        self.list = QListWidget()
        self.list.setDragDropMode(QAbstractItemView.DragDropMode.InternalMove)
        self.list.setMinimumWidth(250)
        for e in read_models():
            it = QListWidgetItem()
            it.setData(Qt.ItemDataRole.UserRole, e["id"])
            it.setFlags(it.flags() | Qt.ItemFlag.ItemIsUserCheckable)
            it.setCheckState(Qt.CheckState.Checked if e["on"] else Qt.CheckState.Unchecked)
            self.list.addItem(it)
        self.list.currentItemChanged.connect(self.show_entry)
        self.list.itemChanged.connect(lambda _it: self.relabel())
        self.list.model().rowsMoved.connect(lambda *_: self.relabel())
        left.addWidget(self.list, 1)
        moves = QHBoxLayout()
        up, down = QPushButton("Up"), QPushButton("Down")
        up.clicked.connect(lambda: self.move(-1))
        down.clicked.connect(lambda: self.move(1))
        moves.addWidget(up)
        moves.addWidget(down)
        moves.addStretch(1)
        left.addLayout(moves)
        body.addLayout(left)
        right = QVBoxLayout()
        self.title = QLabel()
        self.title.setFont(ui_font(11, True))
        self.hint = QLabel()
        self.hint.setWordWrap(True)
        self.hint.setObjectName("dim")
        right.addWidget(self.title)
        right.addWidget(self.hint)
        form = QFormLayout()
        self.url, self.model, self.key = QLineEdit(), QLineEdit(), QLineEdit()
        self.key.setToolTip("The name of the .env variable that holds the key (never the key itself)")
        form.addRow("Server URL", self.url)
        form.addRow("Model", self.model)
        form.addRow("Key variable", self.key)
        self.form = form
        right.addLayout(form)
        self.state = QLabel()
        self.state.setWordWrap(True)
        right.addWidget(self.state)
        right.addStretch(1)
        body.addLayout(right, 1)
        lay.addLayout(body, 1)
        note = QLabel("Keys stay in .env. The bot reads this list at its next message, so no restart is needed. "
                      "A backend that failed is tried again after 5 minutes (PRTS_ROUTE_RETRY).")
        note.setWordWrap(True)
        note.setObjectName("dim")
        lay.addWidget(note)
        buttons = QDialogButtonBox(QDialogButtonBox.StandardButton.Save | QDialogButtonBox.StandardButton.Cancel)
        buttons.accepted.connect(self.accept)
        buttons.rejected.connect(self.reject)
        lay.addWidget(buttons)
        self.setMinimumSize(640, 420)
        self.relabel()
        self.list.setCurrentRow(0)

    def relabel(self):
        self.list.blockSignals(True)
        n = 0
        for i in range(self.list.count()):
            it = self.list.item(i)
            rid = it.data(Qt.ItemDataRole.UserRole)
            on = it.checkState() == Qt.CheckState.Checked
            n += on
            it.setText(f"{n}.  {ROUTES[rid][0]}" if on else f"–   {ROUTES[rid][0]} (off)")
        self.list.blockSignals(False)

    def move(self, step):
        row = self.list.currentRow()
        to = row + step
        if row < 0 or not 0 <= to < self.list.count():
            return
        it = self.list.takeItem(row)
        self.list.insertItem(to, it)
        self.list.setCurrentRow(to)
        self.relabel()

    def keep_fields(self):
        if self.current:
            e = self.entries[self.current]
            e["base_url"], e["model"] = self.url.text().strip(), self.model.text().strip()
            key = self.key.text().strip()
            e["key_env"] = key if ENV_NAME.match(key) else ""

    def show_entry(self, it, _prev=None):
        self.keep_fields()
        if it is None:
            return
        rid = it.data(Qt.ItemDataRole.UserRole)
        self.current = rid
        e = self.entries[rid]
        self.title.setText(ROUTES[rid][0])
        self.hint.setText(ROUTES[rid][1])
        uses = {"claude-code": (), "local": ("url", "model"), "api": ("url", "model", "key"), "anthropic": ("model", "key")}[rid]
        env = self.env
        defaults = {
            "local": (env.get("PRTS_BASE_URL") or "http://127.0.0.1:8081/v1", env.get("PRTS_MODEL") or "local", ""),
            "api": (env.get("PRTS_REMOTE_BASE_URL") or "https://openrouter.ai/api/v1", env.get("PRTS_REMOTE_MODEL") or "model id", KEY_DEFAULT["api"]),
            "anthropic": ("", env.get("PRTS_ANTHROPIC_MODEL") or "claude-sonnet-5-5", KEY_DEFAULT["anthropic"]),
        }.get(rid, ("", "", ""))
        for name, box, value, ph in (("url", self.url, e["base_url"], defaults[0]), ("model", self.model, e["model"], defaults[1]),
                                     ("key", self.key, e["key_env"], defaults[2])):
            box.setText(value)
            box.setPlaceholderText(ph)
            box.setVisible(name in uses)
            self.form.labelForField(box).setVisible(name in uses)
        if rid == "claude-code":
            state = f"Narrator: {self.states_text.get(rid, 'unknown')}. Its model is PRTS_NARRATOR_MODEL in .env."
        elif rid == "local":
            state = f"llama-server: {self.states_text.get(rid, 'not managed here')}."
        else:
            ready, why = route_check(e, env)
            state = f"<span style='color:{tc(RED if ready else AMBER)}'>{'Ready' if ready else 'Not set up'}: {why}</span>"
        self.state.setText(state)

    def values(self):
        self.keep_fields()
        out = []
        for i in range(self.list.count()):
            it = self.list.item(i)
            e = dict(self.entries[it.data(Qt.ItemDataRole.UserRole)])
            e["on"] = it.checkState() == Qt.CheckState.Checked
            out.append(e)
        return out

    def showEvent(self, ev):
        dark_titlebar(self)
        super().showEvent(ev)


def dialog_heading(prts_text, plain_text):
    """A window's heading: tracked red capitals (PRTS) or a plain title (System)."""
    if system_look():
        head = QLabel(plain_text)
        head.setFont(ui_font(13, True))
        return head
    head = QLabel(prts_text)
    head.setObjectName("kicker")
    head.setFont(ui_font(9, True, 2))
    return head


def section_label(text):
    """A section heading in the game's style: small red capitals behind a red bar."""
    if system_look():  # a plain bold heading, like Windows Settings
        lab = QLabel(text)
        lab.setFont(ui_font(10.5, True))
        return lab
    lab = QLabel(text.upper())
    lab.setObjectName("section")
    lab.setFont(ui_font(8.5, True, 2.5))
    return lab


def name_html(title, detail, color=None):
    return f"<b>{title}</b><br><span style='color:{tc(color) if color else DIM}'>{detail}</span>"


def badge_style(label, text, color):
    """The state word: a boxed tag in capitals (PRTS), or plain text like Windows' own lists (System)."""
    if system_look():
        label.setText(text)
        label.setStyleSheet("")
        label.setAlignment(Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter)
    else:
        label.setText(text.upper())
        label.setStyleSheet(f"QLabel#badge {{ color: {color}; border: 1px solid {color}; padding: 1px 7px; }}")


def set_role(btn, role):
    """Switches a button between the plain and the red (primary) look."""
    if btn.property("role") != role:
        btn.setProperty("role", role)
        if system_look():
            btn.setDefault(role == "primary")  # Windows draws the default button in the accent colour
        btn.style().unpolish(btn)
        btn.style().polish(btn)


class Window(QWidget):
    def __init__(self, app):
        super().__init__()
        self.app = app
        self.setWindowTitle("PRTS Control")
        self.setWindowIcon(app_icon())
        outer = QVBoxLayout(self)
        outer.setContentsMargins(18, 14, 18, 12)
        outer.setSpacing(10)
        # Header: logo, "PRTS · Service Control" (the bot's card header style), PRTS's greeting.
        head = QHBoxLayout()
        head.setSpacing(14)
        logo = QLabel()
        pm = logo_pixmap(104)
        if pm:
            # The logo is drawn for a light page (the wiki's): show it on a pale tile.
            pm.setDevicePixelRatio(2.0)
            if system_look():
                pm = logo_pixmap(80)
                pm.setDevicePixelRatio(2.0)
            logo.setPixmap(pm)
            if not system_look():
                logo.setStyleSheet(f"background: #dcdcdc; border: 1px solid {RED}; padding: 3px;")
        else:
            logo.setPixmap(row_pixmap(RED, True, 52))
        head.addWidget(logo, 0, Qt.AlignmentFlag.AlignTop)
        titles = QVBoxLayout()
        titles.setSpacing(2)
        kicker = QLabel("PRTS · SERVICE CONTROL")
        kicker.setObjectName("kicker")
        kicker.setFont(ui_font(8.5, True, 2.5))
        self.greeting = QLabel()
        self.greeting.setObjectName("greeting")
        self.greeting.setFont(ui_font(14 if system_look() else 17, True))
        if system_look():
            kicker.setText("PRTS Control")
            kicker.setObjectName("")
            kicker.setFont(ui_font(9))
        self.clock = QLabel()
        self.clock.setObjectName("dim")
        for w in (kicker, self.greeting, self.clock):
            titles.addWidget(w)
        head.addLayout(titles, 1)
        settings = QPushButton("Settings...")
        settings.setToolTip("How PRTS addresses you (Doctor, your account name or a name you choose),\n"
                            "and the look: the PRTS theme or the normal windows of this computer")
        settings.clicked.connect(app.open_settings)
        head.addWidget(settings, 0, Qt.AlignmentFlag.AlignTop)
        outer.addLayout(head)
        red = QFrame()
        red.setVisible(not system_look())
        red.setObjectName("redline")
        if not system_look():
            outer.addWidget(red)

        panel = QFrame()
        panel.setObjectName("panel")
        grid = QGridLayout(panel)
        grid.setContentsMargins(14, 12, 14, 12)
        grid.setHorizontalSpacing(12)
        grid.setVerticalSpacing(9)
        r = 0
        grid.addWidget(section_label("Services"), r, 0, 1, 7)
        r += 1
        self.rows = {}
        self.model_row = None
        for s in app.services:
            if service_route(s):
                if self.model_row is None:
                    r = self.add_model_row(grid, r)
                continue
            dot = QLabel()
            name = QLabel(name_html(s["label"], s.get("detail", s["unit"])))
            name.setWordWrap(True)
            name.setMinimumWidth(250)
            status = QLabel()
            status.setObjectName("badge")
            status.setFont(ui_font(9.5) if system_look() else ui_font(8.5, True, 1.5))
            status.setAlignment(Qt.AlignmentFlag.AlignCenter)
            status.setFixedSize(96, 24)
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
                grid.addWidget(w, r, c, Qt.AlignmentFlag.AlignVCenter)
            self.rows[s["unit"]] = (dot, status, btn, login)
            r += 1
        if self.model_row is None and app.model_parts():
            r = self.add_model_row(grid, r)
        hl = QFrame()
        hl.setObjectName("hline")
        grid.addWidget(hl, r, 0, 1, 7)
        r += 1
        grid.addWidget(section_label("Systems"), r, 0, 1, 7)
        r += 1
        # Terminal registry: which device runs PRTS (src/instance.ts), with Take over.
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
        clean_dot.setPixmap(row_pixmap(RED))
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
        outer.addWidget(panel)

        # Status report: what being off means, failures, the registry; canon line when all is well.
        report = QFrame()
        report.setObjectName("panel")
        rl = QVBoxLayout(report)
        rl.setContentsMargins(14, 10, 14, 12)
        rl.setSpacing(6)
        rl.addWidget(section_label("Status report"))
        self.notes = QLabel()
        self.notes.setWordWrap(True)
        rl.addWidget(self.notes)
        outer.addWidget(report)

        bar = QHBoxLayout()
        start_all = QPushButton("Start all")
        set_role(start_all, "primary")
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
        footer = QLabel("" if system_look() else FOOTER)
        footer.setObjectName("footer")
        footer.setFont(ui_font(8, False, 1))
        outer.addWidget(footer)
        self.setMinimumWidth(860)
        self.resize(860, 640)

    def add_model_row(self, grid, r):
        """One row for every backend: the services it starts (narrator, local model) and the APIs."""
        app = self.app
        dot = QLabel()
        name = QLabel()
        name.setWordWrap(True)
        name.setMinimumWidth(250)
        status = QLabel()
        status.setObjectName("badge")
        status.setFont(ui_font(9.5) if system_look() else ui_font(8.5, True, 1.5))
        status.setAlignment(Qt.AlignmentFlag.AlignCenter)
        status.setFixedSize(96, 24)
        btn = QPushButton()
        btn.setMinimumWidth(80)
        btn.clicked.connect(app.toggle_model)
        login = QCheckBox("Start on login")
        login.setToolTip("Start the switched-on backends that run on this PC when you log in")
        login.clicked.connect(app.set_model_login)
        logs = QPushButton("Logs")
        logs.setToolTip("Live log of " + ", ".join(BACKEND.log_label(s) for s in app.model_parts()))
        logs.clicked.connect(lambda: app.show_logs(app.model_parts(), "Model"))
        logs.setEnabled(not WINDOWS or any(log_files(s) for s in app.model_parts()))
        backends = QPushButton("Backends...")
        backends.setToolTip("Choose which backends answer and in which order: Claude narrator, local model, a hosted API, the Anthropic API")
        backends.clicked.connect(app.edit_models)
        for c, w in enumerate((dot, name, status, btn, login, logs, backends)):
            grid.addWidget(w, r, c, Qt.AlignmentFlag.AlignVCenter)
        if any(s.get("terminal") for s in app.model_parts()):
            logs.setToolTip(logs.toolTip() + "\nThe narrator's Claude Code terminal opens from there too.")
        r += 1
        self.model_row = (dot, name, status, btn, login)
        return r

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
        self.clean_name.setText(name_html("Clean-up", cleanup_summary(c)))

    def custom_cleanup(self):
        dlg = CleanupDialog(self, read_cleanup())
        if dlg.exec():
            try:
                write_cleanup(all_values=dlg.values())
            except OSError as e:
                QMessageBox.warning(self, "PRTS Control", f"Could not save the clean-up settings: {e}")
        self.show_cleanup()

    def refresh(self, states):
        self.greeting.setText(greeting(owner_name()))
        self.clock.setText(f"Terminal · {THIS_DEVICE} · {time.strftime('%Y-%m-%d %H:%M')}")
        notes = []
        if self.model_row:
            m = self.app.model_view()
            dot, name, status, btn, login = self.model_row
            dot.setPixmap(row_pixmap(m["color"], m["lit"]))
            name.setText(f"<b>Model</b><br>{m['chain_html']}")
            badge_style(status, m["text"], m["color"])
            btn.setText("Stop" if m["running"] else "Start")
            set_role(btn, "" if m["running"] or not m["need"] else "primary")
            btn.setEnabled(m["running"] or bool(m["need"]))
            login.setEnabled(bool(m["need"]))
            login.setChecked(m["login"])
            notes.extend(m["notes"])
        for s in self.app.services:
            if service_route(s):
                continue
            active, enabled = states[s["unit"]]
            text, color = STATE_TEXT.get(active, (active.capitalize(), GREY))
            dot, status, btn, login = self.rows[s["unit"]]
            dot.setPixmap(row_pixmap(color, active in LIT_STATES))
            badge_style(status, text, color)
            on = active in ("active", "activating", "reloading")
            btn.setText("Stop" if on else "Start")
            set_role(btn, "" if on else "primary")
            btn.setEnabled(active != "deactivating" and (not WINDOWS or bool(s.get("start" if active not in ("active", "activating") else "stop"))))
            login.setChecked(enabled)
            if active in ("inactive", "failed") and s.get("when_off"):
                notes.append(f"<b>{s['label']} is off.</b> {s['when_off']}")
            if active == "failed":
                notes.append(f"<b style='color:{tc(AMBER)}'>{s['label']} failed.</b> Press Start to try again, or Logs to see why.")
        summary, level = self.app.reg
        color = LEVEL_COLOR[level]
        self.reg_dot.setPixmap(row_pixmap(color, level != "off"))
        self.reg_name.setText(name_html("Terminal registry", summary, color if level == "warn" else None))
        self.takeover.setEnabled(level == "warn")
        set_role(self.takeover, "primary" if level == "warn" else "")
        if level == "warn":
            notes.append(f"<b style='color:{tc(AMBER)}'>{summary}.</b> Take over runs PRTS on {THIS_DEVICE} instead.")
        b = self.app.backup
        color = LEVEL_COLOR.get(b["level"], GREY)
        self.backup_dot.setPixmap(row_pixmap(color, b["level"] != "off"))
        self.backup_name.setText(name_html("Backups", b["summary"], color if b["level"] in ("bad", "warn") else None))
        self.backup_now.setEnabled(b["installed"] and not b["running"])
        self.backup_login.setEnabled(b["installed"])
        self.backup_login.setChecked(b["enabled"])
        self.backup_folder.setEnabled(bool(b["dir"]))
        if b["level"] == "bad":
            notes.append(f"<b style='color:{tc(AMBER)}'>The last backup failed.</b> Press Logs next to Backups to see why, then Back up now.")
        # PRTS's own words when nothing needs attention (Vigilo, "Pignus").
        self.notes.setText("<br>".join(notes) or "Verified. All systems operational.")
        # Word-wrapped labels need their height for the real width: grow to fit, never clip.
        lay = self.layout()
        need = lay.totalHeightForWidth(self.width()) if lay.hasHeightForWidth() else lay.totalSizeHint().height()
        if self.height() < need:
            self.resize(self.width(), need)

    def showEvent(self, ev):
        dark_titlebar(self)
        super().showEvent(ev)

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
        self.tray = QSystemTrayIcon(status_icon(GREY, lit=False))
        self.tray.setToolTip("PRTS Control")
        self.menu = QMenu()
        title = self.menu.addAction("PRTS · Service Control")
        title.setEnabled(False)
        self.menu.addSeparator()
        self.actions = {}
        self.model_action = None
        for s in self.services:
            if service_route(s):
                if self.model_action is None:
                    self.model_action = QAction("Model", self.menu, checkable=True)
                    self.model_action.triggered.connect(lambda _=False: self.toggle_model())
                    self.menu.addAction(self.model_action)
                continue
            a = QAction(s["label"], self.menu, checkable=True)
            a.triggered.connect(lambda _=False, s=s: self.toggle(s))
            self.menu.addAction(a)
            self.actions[s["unit"]] = a
        if self.model_parts():
            self.menu.addAction("Model backends...", self.edit_models)
        self.menu.addSeparator()
        self.menu.addAction("Start all", self.start_all)
        self.menu.addAction("Stop all", self.stop_all)
        self.menu.addSeparator()
        logs = self.menu.addMenu("Logs")
        logs.addAction("All services", lambda: self.show_logs(self.services))
        if self.model_parts():
            logs.addAction("Model", lambda: self.show_logs(self.model_parts(), "Model"))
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
        self.menu.addAction("Settings (name, look)...", self.open_settings)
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

    def show_logs(self, services, title=None):
        services = [s for s in services if not WINDOWS or log_files(s)]
        if not services:
            QMessageBox.information(self.window, "PRTS Control", "No log file is set for this service (\"log\" in services.json).")
            return
        units = tuple(s["unit"] for s in services)
        w = self.log_windows.get(units)
        if w is None:
            title = title or ("All services" if len(units) > 1 else services[0]["label"])
            w = self.log_windows[units] = LogWindow(list(services), title)
            w.setWindowIcon(app_icon())
        w.show()
        w.raise_()
        w.activateWindow()

    def refresh(self):
        BACKEND.refresh()
        self.states = {s["unit"]: BACKEND.state(s) for s in self.services}
        # The tray counts the Model row as one service: up when every switched-on backend runs.
        plain = [s for s in self.services if not service_route(s)]
        up = [s for s in plain if self.states[s["unit"]][0] == "active"]
        busy = any(self.states[s["unit"]][0] in ("activating", "deactivating", "reloading") for s in self.services)
        rows = len(plain)
        if self.model_parts():
            rows += 1
            m = self.model_view()
            if m["text"] in ("Running", "Ready"):
                up.append(None)
            elif m["text"] in ("Partial", "API only", "Failed"):
                busy = True
        bot = bot_service(self.services)
        self.reg = registry(bool(bot and self.states[bot["unit"]][0] == "active"))
        if self.reg[1] == "warn" and self.last_reg_level not in (None, "warn"):
            self.tray.showMessage("PRTS Control", self.reg[0], QSystemTrayIcon.MessageIcon.Warning, 8000)
        self.last_reg_level = self.reg[1]
        # Tray: the PRTS diamond lit red = all running, amber = some running, changing or
        # another device holds PRTS, grey outline = all off.
        if busy:
            color = AMBER
        elif len(up) == rows:
            color = RED
        elif not up:
            color = GREY
        else:
            color = AMBER
        if self.reg[1] == "warn" and color == RED:
            color = AMBER
        if color != self.tray_color:
            self.tray_color = color
            self.tray.setIcon(status_icon(color, lit=color != GREY))
        lines = []
        if self.model_action is not None:
            m = self.model_view()
            self.model_action.setChecked(m["running"])
            lines.append(f"Model: {m['text']} ({models_summary(m['entries'])})")
        for s in self.services:
            if service_route(s):
                continue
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
        need = self.model_view()["need"] if self.model_parts() else []
        for s in self.services:
            if service_route(s) and s not in need:
                continue
            if not WINDOWS or not self.is_on(s):
                BACKEND.act("start", s)
        QTimer.singleShot(300, self.refresh)

    def stop_all(self):
        if not self.confirm("Stop all PRTS services?\n\nPRTS goes offline on Discord, and the narrator and the local model stop."):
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

    def open_settings(self):
        parent = self.window if self.window.isVisible() else None
        dlg = SettingsDialog(parent)
        if dlg.exec():
            try:
                save_name(dlg.value())
            except OSError as e:
                QMessageBox.warning(parent, "PRTS Control", f"Could not save the name: {e}")
            self.set_theme(dlg.look())
            self.window.refresh(self.states)

    # ── the Model row ──
    def model_parts(self):
        """services.json rows that belong to the Model row (narrator, local model)."""
        return [s for s in self.services if service_route(s)]

    def model_view(self):
        """State of the Model row from the switched-on backends and the services they need."""
        entries = read_models()
        env = bot_env()
        parts = {service_route(s): s for s in self.model_parts()}
        on = [e for e in entries if e["on"]]
        need = [parts[e["id"]] for e in on if e["id"] in parts]
        state = {rid: self.states.get(s["unit"], ("unknown", False)) for rid, s in parts.items()}
        act = {rid: st[0] for rid, st in state.items()}
        cloud = [e for e in on if e["id"] not in parts and route_check(e, env)[0]]
        need_act = [act[service_route(s)] for s in need]
        running = any(a in ("active", "activating", "reloading") for a in act.values())
        if "unknown" in need_act:
            text, color = "Checking", GREY
        elif any(a in ("activating", "reloading") for a in need_act):
            text, color = "Starting", AMBER
        elif any(a == "deactivating" for a in act.values()):
            text, color = "Stopping", AMBER
        elif "failed" in need_act:
            text, color = "Failed", AMBER
        elif need and all(a == "active" for a in need_act):
            text, color = "Running", RED
        elif need and any(a == "active" for a in need_act):
            text, color = "Partial", AMBER
        elif not need and cloud:
            text, color = "Ready", RED
        elif cloud:
            text, color = "API only", AMBER
        elif not on:
            text, color = "No backend", GREY
        else:
            text, color = "Off", GREY
        # The chain, each backend in its own colour: red = can answer now, amber = not set up, grey = off.
        chain, notes, answers = [], [], False
        for e in on:
            label = ROUTES[e["id"]][0]
            if e["id"] in parts:
                ok = act[e["id"]] == "active"
                note = STATE_TEXT.get(act[e["id"]], (act[e["id"]], GREY))[0].lower()
                c = RED if ok else (AMBER if act[e["id"]] in ("activating", "failed") else GREY)
            else:
                ok, note = route_check(e, env)
                c = RED if ok else AMBER
            answers = answers or ok
            chain.append(f"<span style='color:{tc(c)}'>{label}</span> <span style='color:{DIM}'>({note})</span>")
        chain_html = " → ".join(chain) if chain else f"<span style='color:{DIM}'>No backend is switched on: press Backends...</span>"
        for e in on:
            if e["id"] in parts and act[e["id"]] in ("inactive", "failed") and answers:
                notes.append(f"<b>{ROUTES[e['id']][0]} is off.</b> The next backend in the Model list answers instead.")
            elif e["id"] not in parts and not route_check(e, env)[0]:
                notes.append(f"<b style='color:{tc(AMBER)}'>{ROUTES[e['id']][0]} is not set up</b> ({route_check(e, env)[1]}). "
                             "It is skipped until it is: Backends... or .env.")
            if e["id"] in parts and act[e["id"]] == "failed":
                notes.append(f"<b style='color:{tc(AMBER)}'>{ROUTES[e['id']][0]} failed.</b> Press Start to try again, or Logs to see why.")
        if not answers and "unknown" not in need_act:
            notes.insert(0, "<b>Model is off.</b> No backend can answer: /prts gets an offline notice. Press Start"
                            + (", or switch on a backend under Backends..." if not need else "."))
        return {"text": text, "color": color, "lit": color != GREY, "running": running, "need": need, "entries": entries,
                "chain_html": chain_html, "notes": notes,
                "login": bool(need) and all(state[service_route(s)][1] for s in need),
                "states_text": {rid: STATE_TEXT.get(a, (a, None))[0].lower() for rid, a in act.items()}}

    def toggle_model(self):
        m = self.model_view()
        if m["running"]:
            for s in reversed(self.model_parts()):
                if self.is_on(s):
                    BACKEND.act("stop", s)
            word = "stopping"
        else:
            for s in m["need"]:
                BACKEND.act("start", s)
            word = "starting"
        QTimer.singleShot(300, self.refresh)
        if not self.window.isVisible():
            self.tray.showMessage("PRTS Control", f"Model: {word}...", QSystemTrayIcon.MessageIcon.Information, 2500)

    def set_model_login(self, on):
        need = self.model_view()["need"]
        errors = []
        for s in self.model_parts():
            code, out = BACKEND.set_login(s, bool(on) and s in need)
            if code != 0:
                errors.append(f"{s['label']}: {out}")
        if errors:
            QMessageBox.warning(self.window, "PRTS Control", "Could not change start on login:\n" + "\n".join(errors))
        self.refresh()

    def edit_models(self):
        parent = self.window if self.window.isVisible() else None
        dlg = ModelDialog(parent, self.model_view()["states_text"])
        if dlg.exec():
            try:
                write_models(dlg.values())
            except OSError as e:
                QMessageBox.warning(parent, "PRTS Control", f"Could not save the backends: {e}")
        self.refresh()

    def set_theme(self, name):
        if name == THEME["name"]:
            return
        try:
            save_setting("theme", name)
        except OSError as e:
            QMessageBox.warning(self.window, "PRTS Control", f"Could not save the look: {e}")
        apply_theme(self.qapp, name)
        self.tray_color = None  # redraw the tray icon in the new look
        # Rebuild the windows so every font and colour follows the new look.
        for w in self.log_windows.values():
            w.close()
            w.deleteLater()
        self.log_windows = {}
        visible = self.window.isVisible()
        geo = self.window.geometry()
        old = self.window
        self.window = Window(self)
        old.hide()
        old.deleteLater()
        if visible:
            self.window.setGeometry(geo)
            self.show_window()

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
    apply_theme(qapp, theme_setting())  # PRTS (Fusion + STYLE, the same on Windows and Linux) or the desktop's own look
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
