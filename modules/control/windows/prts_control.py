"""PRTS Control for Windows: a tray icon and small window to switch PRTS on and off.

The Windows twin of modules/control/linux/prts_control.py. Instead of systemd
units it drives the scripts in windows\\ (start-bot.bat, stop-bot.ps1,
start-narrator.bat, stop-narrator.bat) and finds running parts by their
command line. The services are listed in services.json: the user copy
%APPDATA%\\prts-control\\services.json if it exists (or PRTS_CONTROL_CONFIG),
else the one next to this file.

  Click the tray icon        open the window
  Right-click the tray icon  quick menu (toggle each service, start all, stop all, logs)
  Logs button / menu         live view of logs\\bot.log (and other log files)
  Terminal registry row      where PRTS runs (this PC or another one), with Take over

Run with --status to print the state of each service and exit (no window).
"""
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = Path(os.environ.get("PRTS_ROOT", HERE.parents[2]))
WIN = ROOT / "windows"
LOGS = ROOT / "logs"
APPDATA = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming"))
USER_CONFIG = APPDATA / "prts-control" / "services.json"
CONFIG = Path(os.environ["PRTS_CONTROL_CONFIG"]) if os.environ.get("PRTS_CONTROL_CONFIG") else (USER_CONFIG if USER_CONFIG.exists() else HERE / "services.json")
# Optional app icon: any square PNG (not shipped with the code; see README).
LOGO = Path(os.environ["PRTS_CONTROL_ICON"]) if os.environ.get("PRTS_CONTROL_ICON") else HERE.parent / "linux" / "prts-logo.png"
STARTUP = APPDATA / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup"
# The name this device shows in the registry: PRTS_INSTANCE_NAME (same setting as the bot) or the PC name.
THIS_DEVICE = os.environ.get("PRTS_INSTANCE_NAME") or os.environ.get("COMPUTERNAME") or __import__("socket").gethostname()
NO_WINDOW = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW: no console flashes

DEFAULT_SERVICES = [
    {"id": "bot", "label": "Discord bot", "detail": "Discord login, slash commands, music",
     "match": ["bun", "bot.ts"], "start": "hidden:windows\\start-bot.bat", "stop": "ps:windows\\stop-bot.ps1",
     "log": "logs\\bot.log", "confirm_stop": True,
     "when_off": "PRTS is offline on Discord: no slash commands, no music, no replies at all."},
    {"id": "narrator", "label": "Claude narrator", "detail": "Claude Code session for the claude-code backend",
     "match": ["cmd.exe", "start-narrator.bat"], "start": "console:windows\\start-narrator.bat",
     "stop": "hidden:windows\\stop-narrator.bat",
     "when_off": "Backends set to claude-code get an offline notice; with auto, the fallback model answers instead."},
]


def rel(p):
    """A path from services.json (written with backslashes) under the repo root."""
    return ROOT / p.replace("\\", "/")


def load_services():
    try:
        return json.loads(CONFIG.read_text(encoding="utf-8"))["services"]
    except (OSError, ValueError, KeyError):
        return DEFAULT_SERVICES


def processes():
    """[(name, command line)] of every process, through PowerShell (one call for all services)."""
    ps = "Get-CimInstance Win32_Process | Select-Object Name,CommandLine | ConvertTo-Json -Compress"
    try:
        r = subprocess.run(["powershell.exe", "-NoProfile", "-Command", ps], capture_output=True, text=True,
                           timeout=15, creationflags=NO_WINDOW)
        rows = json.loads(r.stdout or "[]")
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return None
    if isinstance(rows, dict):
        rows = [rows]
    return [((p.get("Name") or "").lower(), (p.get("CommandLine") or "").lower()) for p in rows]


def is_running(s, procs):
    name, *parts = [m.lower() for m in s.get("match", [])]
    return any(n.startswith(name.removesuffix(".exe")) and all(x in cmd for x in parts) for n, cmd in procs)


def run(spec):
    """Runs a start/stop spec without waiting: hidden:<bat>, console:<bat>, ps:<ps1>, or a plain command."""
    kind, _, target = spec.partition(":") if spec.split(":", 1)[0] in ("hidden", "console", "ps") else ("", "", spec)
    path = str(rel(target)) if target else ""
    try:
        if kind == "hidden":
            subprocess.Popen(["wscript.exe", str(WIN / "run-hidden.vbs"), path], cwd=ROOT, creationflags=NO_WINDOW)
        elif kind == "console":
            subprocess.Popen(["cmd.exe", "/c", "start", "", path], cwd=ROOT, creationflags=NO_WINDOW)
        elif kind == "ps":
            subprocess.Popen(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path], cwd=ROOT,
                             creationflags=NO_WINDOW)
        else:
            subprocess.Popen(spec, cwd=ROOT, shell=True, creationflags=NO_WINDOW)
    except OSError:
        pass


def startup_file(s):
    return STARTUP / f"PRTS {s['label']}.cmd"


def starts_on_login(s):
    return startup_file(s).exists()


def set_login(s, on):
    """Start on login = a small .cmd in the Startup folder that runs the service's start spec."""
    f = startup_file(s)
    if not on:
        f.unlink(missing_ok=True)
        return
    kind, _, target = s["start"].partition(":")
    path = rel(target)
    line = {"hidden": f'wscript.exe "{WIN / "run-hidden.vbs"}" "{path}"', "console": f'start "" "{path}"',
            "ps": f'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{path}"'}.get(kind, s["start"])
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(f'@echo off\r\nrem Made by PRTS Control ("Start on login"). Untick it there to remove this file.\r\ncd /d "{ROOT}"\r\n{line}\r\n',
                 encoding="utf-8")


def registry():
    """logs\\instance.json, written by the bot: where PRTS runs (src/instance.ts)."""
    try:
        return json.loads((LOGS / "instance.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def registry_text(reg, bot_running):
    """(summary, level) for the Terminal registry row."""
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


def print_status():
    procs = processes() or []
    for s in load_services():
        on = is_running(s, procs)
        print(f"{s['label']:<16} {'Running' if on else 'Off':<10} {'starts on login' if starts_on_login(s) else 'manual'}")
    bot = next((s for s in load_services() if s.get("id") == "bot"), None)
    print(f"{'Registry':<16} {registry_text(registry(), bool(bot and is_running(bot, procs)))[0]}")


if __name__ == "__main__" and "--status" in sys.argv:
    print_status()
    sys.exit(0)

try:
    from PyQt6.QtCore import Qt, QTimer, QLockFile, QDir, QUrl
    from PyQt6.QtGui import QIcon, QPixmap, QPainter, QColor, QAction, QFontDatabase, QDesktopServices
    from PyQt6.QtWidgets import (QApplication, QSystemTrayIcon, QMenu, QWidget, QLabel, QPushButton, QCheckBox,
                                 QGridLayout, QVBoxLayout, QHBoxLayout, QMessageBox, QFrame, QPlainTextEdit, QLineEdit)
except ImportError:
    try:
        from PySide6.QtCore import Qt, QTimer, QLockFile, QDir, QUrl
        from PySide6.QtGui import QIcon, QPixmap, QPainter, QColor, QAction, QFontDatabase, QDesktopServices
        from PySide6.QtWidgets import (QApplication, QSystemTrayIcon, QMenu, QWidget, QLabel, QPushButton, QCheckBox,
                                       QGridLayout, QVBoxLayout, QHBoxLayout, QMessageBox, QFrame, QPlainTextEdit, QLineEdit)
    except ImportError:
        msg = "PRTS Control needs PyQt6. Install it with:\n\n  py -m pip install --user PyQt6\n\nor run modules\\control\\windows\\install.ps1."
        print(msg, file=sys.stderr)
        try:
            import ctypes
            ctypes.windll.user32.MessageBoxW(None, msg, "PRTS Control", 0x10)
        except (ImportError, AttributeError, OSError):
            pass
        sys.exit(1)

GREEN, YELLOW, RED, GREY = "#3fb950", "#f2a33a", "#e5534b", "#8b949e"
LEVEL_COLOR = {"ok": GREEN, "warn": YELLOW, "bad": RED, "off": GREY}
MAX_LOG_LINES = 5000


def dot_icon(color, size=64):
    pm = QPixmap(size, size)
    pm.fill(Qt.GlobalColor.transparent)
    p = QPainter(pm)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(QColor(color))
    p.drawEllipse(2, 2, size - 4, size - 4)
    p.end()
    return QIcon(pm)


def logo_pixmap(size):
    if not LOGO.is_file():
        return None
    pm = QPixmap(str(LOGO))
    return None if pm.isNull() else pm.scaled(size, size, Qt.AspectRatioMode.KeepAspectRatio, Qt.TransformationMode.SmoothTransformation)


def app_icon():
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


class LogWindow(QWidget):
    """Live tail of one or more log files. Stops reading while hidden."""

    def __init__(self, files, title):
        super().__init__()
        self.files = [rel(f) for f in files]
        self.pos = {}
        self.paused = False
        self.setWindowTitle(f"{title} - PRTS Control logs")
        outer = QVBoxLayout(self)
        bar = QHBoxLayout()
        self.filter = QLineEdit()
        self.filter.setPlaceholderText("Filter (text to match)")
        self.filter.setClearButtonEnabled(True)
        self.filter.returnPressed.connect(self.reload)
        self.pause_btn = QPushButton("Pause")
        self.pause_btn.clicked.connect(self.toggle_pause)
        clear = QPushButton("Clear")
        clear.clicked.connect(lambda: self.view.clear())
        copy = QPushButton("Copy all")
        copy.clicked.connect(lambda: QApplication.clipboard().setText(self.view.toPlainText()))
        folder = QPushButton("Folder")
        folder.clicked.connect(lambda: QDesktopServices.openUrl(QUrl.fromLocalFile(str(LOGS))))
        for w in (self.filter, self.pause_btn, clear, copy, folder):
            bar.addWidget(w)
        bar.setStretchFactor(self.filter, 1)
        outer.addLayout(bar)
        self.view = QPlainTextEdit()
        self.view.setReadOnly(True)
        self.view.setMaximumBlockCount(MAX_LOG_LINES)
        self.view.setLineWrapMode(QPlainTextEdit.LineWrapMode.NoWrap)
        self.view.setFont(QFontDatabase.systemFont(QFontDatabase.SystemFont.FixedFont))
        outer.addWidget(self.view)
        self.status = QLabel("Following " + ", ".join(str(f.relative_to(ROOT)) for f in self.files))
        self.status.setStyleSheet("color: gray")
        outer.addWidget(self.status)
        self.timer = QTimer(self)
        self.timer.timeout.connect(self.poll)
        self.resize(1000, 560)

    def reload(self):
        self.view.clear()
        self.pos = {}
        for f in self.files:  # start with the last ~300 lines of each file
            try:
                self.pos[f] = max(0, f.stat().st_size - 64_000)
            except OSError:
                self.pos[f] = 0
        self.poll(first=True)

    def poll(self, first=False):
        if self.paused:
            return
        needle = self.filter.text().strip().lower()
        for f in self.files:
            try:
                size = f.stat().st_size
            except OSError:
                continue
            start = self.pos.get(f, 0)
            if size < start:  # the file was started over (start-bot.bat does that)
                start = 0
            if size == start:
                continue
            with open(f, "rb") as fh:
                fh.seek(start)
                data = fh.read(size - start)
            self.pos[f] = size
            lines = data.decode("utf-8", errors="replace").splitlines()
            if first and start > 0:
                lines = lines[1:]  # drop the partial first line
            tag = f"[{f.stem}] " if len(self.files) > 1 else ""
            for line in lines[-MAX_LOG_LINES:]:
                if line.strip() and (not needle or needle in line.lower()):
                    self.append(tag + line)

    def append(self, line):
        bar = self.view.verticalScrollBar()
        at_bottom = bar.value() >= bar.maximum() - 4
        low = line.lower()
        color = RED if any(w in low for w in ("error", "failed", "exception")) else YELLOW if "warn" in low else None
        if color:
            esc = line.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            self.view.appendHtml(f"<span style='color:{color}; white-space:pre'>{esc}</span>")
        else:
            self.view.appendPlainText(line)
        if at_bottom:
            bar.setValue(bar.maximum())

    def toggle_pause(self):
        self.paused = not self.paused
        self.pause_btn.setText("Resume" if self.paused else "Pause")

    def showEvent(self, ev):
        if not self.timer.isActive():
            self.reload()
            self.timer.start(1000)
        super().showEvent(ev)

    def closeEvent(self, ev):
        self.timer.stop()
        ev.accept()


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
            dot, status = QLabel(), QLabel()
            name = QLabel(f"<b>{s['label']}</b><br><span style='color:gray'>{s.get('detail', '')}</span>")
            name.setWordWrap(True)
            btn = QPushButton()
            btn.setMinimumWidth(80)
            btn.clicked.connect(lambda _=False, s=s: app.toggle(s))
            login = QCheckBox("Start on login")
            login.clicked.connect(lambda checked, s=s: app.set_login(s, checked))
            for c, w in enumerate((dot, name, status, btn, login)):
                grid.addWidget(w, r, c)
            if s.get("log"):
                logs = QPushButton("Logs")
                logs.setToolTip(f"Live view of {s['log']}")
                logs.clicked.connect(lambda _=False, s=s: app.show_logs([s]))
                grid.addWidget(logs, r, 5)
            self.rows[s["id"]] = (dot, status, btn, login)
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
        grid.setColumnStretch(1, 1)
        outer.addLayout(grid)
        line = QFrame()
        line.setFrameShape(QFrame.Shape.HLine)
        outer.addWidget(line)
        self.notes = QLabel()
        self.notes.setWordWrap(True)
        outer.addWidget(self.notes)
        bar = QHBoxLayout()
        for text, fn in (("Start all", app.start_all), ("Stop all", app.stop_all), ("All logs", lambda: app.show_logs(app.services))):
            b = QPushButton(text)
            b.clicked.connect(fn)
            bar.addWidget(b)
        bar.addStretch(1)
        close = QPushButton("Close")
        close.clicked.connect(self.hide)
        bar.addWidget(close)
        outer.addLayout(bar)
        self.setMinimumWidth(680)

    def refresh(self):
        notes = []
        for s in self.app.services:
            on = self.app.running.get(s["id"])
            text, color = ("Checking...", GREY) if on is None else ("Running", GREEN) if on else ("Off", RED)
            dot, status, btn, login = self.rows[s["id"]]
            dot.setPixmap(dot_icon(color, 18).pixmap(18, 18))
            status.setText(f"<span style='color:{color}'>{text}</span>")
            btn.setText("Stop" if on else "Start")
            login.setChecked(starts_on_login(s))
            if on is False and s.get("when_off"):
                notes.append(f"<b>{s['label']} is off:</b> {s['when_off']}")
        summary, level = self.app.reg
        color = LEVEL_COLOR[level]
        self.reg_dot.setPixmap(dot_icon(color, 18).pixmap(18, 18))
        self.reg_name.setText(f"<b>Terminal registry</b><br><span style='color:{color if level == 'warn' else 'gray'}'>{summary}</span>")
        self.takeover.setEnabled(level == "warn")
        self.notes.setText("<br>".join(notes) or "All PRTS services are running.")
        self.adjustSize()

    def closeEvent(self, ev):
        ev.ignore()  # closing the window keeps the tray icon running
        self.hide()


class Control:
    def __init__(self, qapp):
        self.qapp = qapp
        self.services = load_services()
        self.running = {}
        self.reg = ("checking...", "off")
        self.last_reg_state = None
        self.procs = None
        self.busy = False
        self.tray_color = GREY
        self.tray = QSystemTrayIcon(status_icon(GREY))
        self.tray.setToolTip("PRTS Control")
        self.menu = QMenu()
        self.actions = {}
        for s in self.services:
            a = QAction(s["label"], self.menu, checkable=True)
            a.triggered.connect(lambda _=False, s=s: self.toggle(s))
            self.menu.addAction(a)
            self.actions[s["id"]] = a
        self.menu.addSeparator()
        self.menu.addAction("Start all", self.start_all)
        self.menu.addAction("Stop all", self.stop_all)
        self.menu.addAction(f"Run PRTS on {THIS_DEVICE} (take over)", self.take_over)
        self.menu.addSeparator()
        logs = self.menu.addMenu("Logs")
        logs.addAction("All logs", lambda: self.show_logs(self.services))
        for s in self.services:
            if s.get("log"):
                logs.addAction(s["label"], lambda s=s: self.show_logs([s]))
        self.log_windows = {}
        self.menu.addSeparator()
        self.menu.addAction("Open PRTS Control", self.show_window)
        self.menu.addAction("Quit (services keep running)", qapp.quit)
        self.tray.setContextMenu(self.menu)
        self.tray.activated.connect(self.on_activated)
        self.window = Window(self)
        self.timer = QTimer()
        self.timer.timeout.connect(self.tick)
        self.timer.start(1000)
        self.poll()
        self.tray.show()

    # The process list takes a moment on Windows, so it is read on a worker thread every 3 s.
    def poll(self):
        if self.busy:
            return
        self.busy = True

        def work():
            self.procs = processes()
            self.busy = False

        threading.Thread(target=work, daemon=True).start()

    def tick(self):
        if self.procs is not None:
            procs, self.procs = self.procs, None
            self.apply(procs)
        if int(time.time()) % 3 == 0:
            self.poll()

    def apply(self, procs):
        self.running = {s["id"]: is_running(s, procs) for s in self.services}
        bot = next((s for s in self.services if s.get("id") == "bot"), None)
        reg = registry()
        self.reg = registry_text(reg, bool(bot and self.running.get("bot")))
        st = reg and reg.get("state")
        if st != self.last_reg_state and self.last_reg_state is not None and st == "waiting":
            self.tray.showMessage("PRTS Control", self.reg[0], QSystemTrayIcon.MessageIcon.Warning, 8000)
        self.last_reg_state = st
        up = [s for s in self.services if self.running.get(s["id"])]
        color = GREEN if len(up) == len(self.services) else RED if not up else YELLOW
        if self.reg[1] == "warn":
            color = YELLOW
        if color != self.tray_color:
            self.tray_color = color
            self.tray.setIcon(status_icon(color))
        lines = [f"{s['label']}: {'Running' if self.running.get(s['id']) else 'Off'}" for s in self.services]
        for s in self.services:
            self.actions[s["id"]].setChecked(bool(self.running.get(s["id"])))
        self.tray.setToolTip("PRTS Control\n" + "\n".join(lines) + f"\nRegistry: {self.reg[0]}"[:120])
        if self.window.isVisible():
            self.window.refresh()

    def on_activated(self, reason):
        if reason in (QSystemTrayIcon.ActivationReason.Trigger, QSystemTrayIcon.ActivationReason.DoubleClick):
            self.show_window()

    def show_window(self):
        self.window.refresh()
        self.window.show()
        self.window.raise_()
        self.window.activateWindow()

    def show_logs(self, services):
        files = tuple(s["log"] for s in services if s.get("log"))
        if not files:
            return
        w = self.log_windows.get(files)
        if w is None:
            title = "All logs" if len(files) > 1 else services[0]["label"]
            w = self.log_windows[files] = LogWindow(list(files), title)
            w.setWindowIcon(app_icon())
        w.show()
        w.raise_()
        w.activateWindow()

    def confirm(self, text):
        box = QMessageBox(QMessageBox.Icon.Warning, "PRTS Control", text, QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No)
        box.setDefaultButton(QMessageBox.StandardButton.No)
        return box.exec() == QMessageBox.StandardButton.Yes

    def toggle(self, s):
        on = self.running.get(s["id"])
        if on:
            if s.get("confirm_stop") and not self.confirm(f"Stop {s['label']}?\n\n{s.get('when_off', '')}"):
                return
            run(s["stop"])
        else:
            run(s["start"])
        QTimer.singleShot(1500, self.poll)
        if not self.window.isVisible():
            self.tray.showMessage("PRTS Control", f"{s['label']}: {'stopping' if on else 'starting'}...",
                                  QSystemTrayIcon.MessageIcon.Information, 2500)

    def start_all(self):
        # start-narrator.bat also starts the bot; starting both is harmless (a second bot exits at once).
        for s in self.services:
            if not self.running.get(s["id"]):
                run(s["start"])
        QTimer.singleShot(1500, self.poll)

    def stop_all(self):
        if not self.confirm("Stop all PRTS services?\n\nPRTS goes offline on Discord."):
            return
        for s in reversed(self.services):
            run(s["stop"])
        QTimer.singleShot(1500, self.poll)

    def take_over(self):
        if not self.confirm(f"Run PRTS on {THIS_DEVICE}?\n\nThe device running it now hands over at its next check-in "
                            "(within a minute) and stops."):
            return
        run("hidden:windows\\takeover-bot.bat")
        QTimer.singleShot(3000, self.poll)

    def set_login(self, s, on):
        try:
            set_login(s, on)
        except OSError as e:
            QMessageBox.warning(self.window, "PRTS Control", f"Could not change the Startup folder:\n{e}")
        self.window.refresh()


def main():
    qapp = QApplication(sys.argv)
    qapp.setApplicationName("PRTS Control")
    qapp.setWindowIcon(app_icon())
    qapp.setQuitOnLastWindowClosed(False)
    lock = QLockFile(QDir.tempPath() + "/prts-control.lock")
    if not lock.tryLock(100):
        return 0  # already running: the tray icon is there
    ctl = Control(qapp)
    if "--show" in sys.argv or not QSystemTrayIcon.isSystemTrayAvailable():
        ctl.show_window()
    return qapp.exec()


if __name__ == "__main__":
    sys.exit(main())
