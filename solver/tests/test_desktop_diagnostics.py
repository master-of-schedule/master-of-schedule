import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import patch

from draft_solver import desktop


class DesktopDiagnosticsTests(unittest.TestCase):
    def test_inventory_distinguishes_missing_dlls_and_load_errors(self):
        with tempfile.TemporaryDirectory() as working:
            bundle = Path(working) / "_internal"
            system32 = Path(working) / "System32"
            ortools = bundle / "ortools"
            libraries = ortools / ".libs"
            helper_dir = ortools / "sat" / "python"
            for folder in (system32, libraries, helper_dir):
                folder.mkdir(parents=True)
            (libraries / "ortools.dll").touch()
            (system32 / "msvcp140.dll").touch()
            helper = helper_dir / "cp_model_helper.cp311-win_amd64.pyd"
            helper.touch()
            helper_results = iter(("load failed (WinError 126)", "loaded"))

            def probe(file):
                return next(helper_results) if file == helper else "loaded"

            with (patch.object(desktop, "_probe_dll", side_effect=probe),
                  patch.object(desktop.os, "add_dll_directory", return_value=nullcontext(), create=True) as add_dir):
                report = "\n".join(desktop._windows_dll_report(bundle, ortools, system32))

            self.assertIn("ortools.dll — ortools/.libs: loaded", report)
            self.assertIn("msvcp140.dll — System32: loaded", report)
            self.assertIn("vcruntime140.dll — missing from checked locations", report)
            self.assertIn(f"{helper.name} — load failed (WinError 126)", report)
            self.assertIn(f"{helper.name} with ortools/.libs on the DLL search path — loaded", report)
            self.assertNotIn(working, report)
            add_dir.assert_called_once_with(libraries)

    def test_input_error_trace_excludes_input_path_and_message(self):
        try:
            raise ValueError("Invalid rules in private-schedule.json")
        except ValueError as error:
            report = "\n".join(desktop._failure_trace("check", error))

        self.assertIn("Failed step: check", report)
        self.assertIn("test_desktop_diagnostics.py:", report)
        self.assertIn("ValueError", report)
        self.assertNotIn("private-schedule.json", report)
