#!/usr/bin/env python3
"""PRTS Control on Windows: starts the shared app in modules/control/prts_control.py
(one app for Linux and Windows; see that file and modules/control/README.md)."""
import runpy
from pathlib import Path

runpy.run_path(str(Path(__file__).resolve().parents[1] / "prts_control.py"), run_name="__main__")
