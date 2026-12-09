"""Run the executable entry point against a synthetic Cyrillic-path draft job."""

import json
import subprocess
import sys
import tempfile
from pathlib import Path

from test_preflight import export_fixture, rules_fixture


def main(executable: Path) -> int:
    with tempfile.TemporaryDirectory(prefix="черновик-") as temporary:
        root = Path(temporary)
        export_path = root / "расписание.json"
        rules_path = root / "правила.json"
        result_path = root / "результат.json"
        preview_path = root / "пробный черновик.json"
        export_path.write_text(json.dumps(export_fixture(), ensure_ascii=False), encoding="utf-8")
        rules_path.write_text(json.dumps(rules_fixture(), ensure_ascii=False), encoding="utf-8")
        before = export_path.read_bytes()
        completed = subprocess.run([str(executable), "solve", "--export", str(export_path),
                                    "--rules", str(rules_path), "--lesson-list-id", "list-1",
                                    "--output", str(result_path), "--max-seconds", "20"],
                                   check=False, capture_output=True, text=True, timeout=60)
        if completed.returncode != 0:
            print(completed.stderr or completed.stdout, file=sys.stderr)
            return 1
        result = json.loads(result_path.read_text(encoding="utf-8"))
        if result.get("status") != "complete" or len(result.get("placements", [])) != 2:
            print("Executable did not create a complete synthetic result.", file=sys.stderr)
            return 1
        preview = subprocess.run([str(executable), "preview-export", "--export", str(export_path),
                                  "--rules", str(rules_path), "--result", str(result_path),
                                  "--name", "Пробный черновик", "--output", str(preview_path)],
                                 check=False, capture_output=True, text=True, timeout=60)
        if preview.returncode != 0:
            print(preview.stderr or preview.stdout, file=sys.stderr)
            return 1
        preview_data = json.loads(preview_path.read_text(encoding="utf-8"))
        if (len(preview_data.get("scheduleVersions", [])) != 2
                or preview_data["scheduleVersions"][-1].get("lessonListId") != "list-1"):
            print("Executable did not create a linked preview version.", file=sys.stderr)
            return 1
        if export_path.read_bytes() != before:
            print("Executable modified the source export.", file=sys.stderr)
            return 1
        print("Executable solved and prepared a preview without modifying its input.")
        return 0


if __name__ == "__main__":
    raise SystemExit(main(Path(sys.argv[1])))
