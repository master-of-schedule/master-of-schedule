"""Exercise the packaged command from a separate folder with synthetic data."""

import copy
import json
import os
import shutil
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

from draft_solver.desktop import ORTOOLS_DLLS, WINDOWS_RUNTIME_DLLS
from test_preflight import export_fixture, rules_fixture


def _write(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def _read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def _placements(version):
    return Counter((class_name, day, period, row["requirementId"], row["room"])
                   for class_name, days in version["schedule"].items()
                   for day, periods in days.items()
                   for period, cell in periods.items()
                   for row in cell["lessons"])


def _fixture():
    export = export_fixture()
    rules = rules_fixture()
    export["rooms"][0]["fullName"] = "Room 101"
    export["classes"].append({"id": "class-2", "name": "5B", "isPartner": True})
    export["teachers"].append({"id": "teacher-2", "name": "Teacher B", "bans": {}, "subjects": []})
    export["lessonRequirements"].append({
        "id": "partner-req", "lessonListId": "list-1", "type": "class",
        "classOrGroup": "5B", "subject": "Mathematics", "teacher": "Teacher B", "countPerWeek": 1})
    rules["teacherRules"]["Teacher B"] = {}
    source = export["scheduleVersions"][0]
    source["type"] = "template"
    source["substitutions"] = []
    source["schedule"] = {"5B": {"Ср": {"3": {"lessons": [
        {"id": "partner-lesson", "requirementId": "partner-req",
         "subject": "Mathematics", "teacher": "Teacher B", "room": "-101-"}
    ]}}}}
    return export, rules


def _solve_and_export(run, root, source, rules_path, name, expected_count):
    export_path = root / f"{name} — расписание.json"
    result_path = root / f"{name} — результат.json"
    preview_path = root / f"{name} — пробная версия.json"
    checkpoint_dir = root / f"{name} — контрольная точка"
    _write(export_path, source)
    before = export_path.read_bytes()
    version_id = source["scheduleVersions"][-1]["id"]
    run("solve", "--export", str(export_path), "--rules", str(rules_path),
        "--lesson-list-id", "list-1", "--version-id", version_id,
        "--output", str(result_path), "--checkpoint-dir", str(checkpoint_dir), "--max-seconds", "20")
    result = _read(result_path)
    if result["status"] != "complete" or len(result["placements"]) != expected_count:
        raise ValueError(f"{name}: executable did not place every required lesson.")
    if _read(checkpoint_dir / "best.json")["placements"] != result["placements"]:
        raise ValueError(f"{name}: the saved checkpoint differs from the final draft.")
    run("preview-export", "--export", str(export_path), "--rules", str(rules_path),
        "--result", str(result_path), "--name", name, "--output", str(preview_path))
    preview = _read(preview_path)
    if (preview["scheduleVersions"][:-1] != source["scheduleVersions"]
            or preview["scheduleVersions"][-1]["lessonListId"] != "list-1"):
        raise ValueError(f"{name}: preview did not preserve the source versions and lesson list.")
    old = _placements(source["scheduleVersions"][-1])
    new = _placements(preview["scheduleVersions"][-1])
    if old - new or sum(new.values()) != expected_count:
        raise ValueError(f"{name}: the preview lost or changed protected placements.")
    if export_path.read_bytes() != before:
        raise ValueError(f"{name}: executable modified its source export.")
    return preview


def main(executable: Path) -> int:
    executable = executable.resolve()
    with tempfile.TemporaryDirectory(prefix="черновик — ") as temporary:
        root = Path(temporary)
        env = os.environ.copy()
        if os.name == "nt":
            # Run a relocated copy without the Python installation used to build it.
            internal = executable.parent / "_internal"
            if not any(internal.glob("python3*.dll")):
                raise ValueError("The package does not contain its Python runtime.")
            missing = [name for name in ORTOOLS_DLLS if not (internal / "ortools" / ".libs" / name).is_file()]
            missing.extend(name for name in WINDOWS_RUNTIME_DLLS if not (internal / name).is_file())
            if missing:
                raise ValueError(f"Windows libraries missing from the package: {', '.join(missing)}")
            relocated = root / "Переносная папка"
            shutil.copytree(executable.parent, relocated)
            executable = relocated / executable.name
            system_root = Path(os.environ["SystemRoot"])
            env = {key: value for key, value in env.items()
                   if not key.upper().startswith("PYTHON") and key.upper() != "VIRTUAL_ENV"}
            env["PATH"] = os.pathsep.join(map(str, (system_root / "System32", system_root)))
            if shutil.which("python.exe", path=env["PATH"]):
                raise ValueError("Executable smoke test unexpectedly has system Python on PATH.")

        def run(*args):
            completed = subprocess.run([str(executable), *args], cwd=root, env=env, check=False,
                                       capture_output=True, text=True, encoding="utf-8",
                                       errors="replace", timeout=60)
            if completed.returncode != 0:
                raise RuntimeError(completed.stderr or completed.stdout)

        export, rules = _fixture()
        rules_path = root / "правила.json"
        _write(rules_path, rules)
        original_rules = rules_path.read_bytes()

        first = _solve_and_export(run, root, export, rules_path, "Пустая сетка", 3)
        expanded = copy.deepcopy(first)
        next(row for row in expanded["lessonRequirements"] if row["id"] == "req-1")["countPerWeek"] = 4
        _solve_and_export(run, root, expanded, rules_path, "Дозаполнение", 5)
        if rules_path.read_bytes() != original_rules:
            raise ValueError("Executable modified the rule snapshot.")
        if os.name == "nt":
            marker = root / "gui-ready.txt"
            subprocess.run([str(executable.with_name("RSHR-Draft.exe")), "--smoke-marker", str(marker)],
                           cwd=root, env=env, check=True, timeout=30)
            report = marker.read_text(encoding="utf-8")
            if not report.startswith("ready\n") or "DLL inventory and load checks" not in report:
                raise ValueError("The packaged desktop window did not open and report Windows libraries.")
            print(report)
        print("Executable placed a blank grid and then added two lessons while preserving the previous placements.")
        return 0


if __name__ == "__main__":
    raise SystemExit(main(Path(sys.argv[1])))
