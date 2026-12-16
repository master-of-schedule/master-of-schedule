"""Use real Tk widgets to exercise the desktop workflow on a display."""

import tempfile
import time
import tkinter as tk
from pathlib import Path
from unittest.mock import patch

from draft_solver.desktop import DraftWindow
from smoke_executable import _fixture, _placements, _read, _write


def _wait(root, condition):
    deadline = time.monotonic() + 15
    while not condition():
        root.update()
        if time.monotonic() > deadline:
            raise RuntimeError("The desktop workflow did not advance.")
        time.sleep(0.02)


def main():
    root = tk.Tk()
    try:
        window = DraftWindow(root)
        root.update()
        with tempfile.TemporaryDirectory(prefix="Окно составителя ") as working:
            path = Path(working)
            source, rules, output = (path / filename for filename in (
                "Расписание.json", "Правила.json", "Черновик.json"))
            fixture, rule_snapshot = _fixture()
            _write(source, fixture)
            _write(rules, rule_snapshot)
            with patch("draft_solver.desktop.filedialog.askopenfilename", side_effect=[str(source), str(rules)]):
                window.export_button.invoke()
                window.rules_button.invoke()
            window.mode_box.current(1)
            window.mode_box.event_generate("<<ComboboxSelected>>")
            window.check_button.invoke()
            _wait(root, lambda: window.busy is None)
            assert window.prepared is not None, window.details.get("1.0", "end")
            assert window.solve_button.instate(["!disabled"])
            with patch("draft_solver.desktop.filedialog.askdirectory", return_value=str(path)):
                window.solve_button.invoke()
            _wait(root, lambda: window.busy is None)
            assert window.save_button.instate(["!disabled"]), window.status.get()
            with (patch("draft_solver.desktop.filedialog.asksaveasfilename", return_value=str(output)),
                  patch("draft_solver.desktop.messagebox.showinfo")):
                window.save_button.invoke()
            saved = _read(output)
            assert saved["scheduleVersions"][:-1] == fixture["scheduleVersions"]
            assert sum(_placements(saved["scheduleVersions"][-1]).values()) == 3
            assert not (_placements(fixture["scheduleVersions"][0]) - _placements(saved["scheduleVersions"][-1]))
            assert all(button.winfo_viewable() for button in (window.check_button, window.solve_button,
                                                            window.stop_button, window.save_button,
                                                            window.diagnostic_button))
            print("Desktop widgets selected files, checked inputs, ran the solver and saved a preview.")

            error = ImportError("DLL load failed while importing cp_model_helper: The specified module could not be found.")
            with (patch("draft_solver.desktop.run_draft", side_effect=error),
                  patch("draft_solver.desktop.filedialog.askdirectory", return_value=str(path))):
                window.solve_button.invoke()
                _wait(root, lambda: window.busy is None)
            assert "Сохранить диагностику" in window.details.get("1.0", "end")
            report = path / "rshr-diagnostics.txt"
            with (patch("draft_solver.desktop.filedialog.asksaveasfilename", return_value=str(report)),
                  patch("draft_solver.desktop.messagebox.showinfo")):
                window.diagnostic_button.invoke()
            diagnostics = report.read_text(encoding="utf-8-sig")
            assert "Failed step: solve" in diagnostics
            assert "Traceback" in diagnostics and str(error) in diagnostics
            assert str(source) not in diagnostics and str(rules) not in diagnostics
            print("Desktop saved a diagnostic report for a failed solver import.")
    finally:
        root.destroy()


if __name__ == "__main__":
    main()
