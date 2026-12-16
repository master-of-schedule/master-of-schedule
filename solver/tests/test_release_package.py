import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from draft_solver.preflight import inspect_export
from package_release import build_release, release_notes, release_version


class ReleasePackageTests(unittest.TestCase):
    def test_selects_notes_for_the_exact_solver_tag(self):
        version = release_version("solver/v0.1.0-alpha.1")
        self.assertEqual(version, "0.1.0-alpha.1")
        self.assertEqual(release_notes("## [0.1.0]\nStable\n## [0.1.0-alpha.1]\nAlpha\n", version), "Alpha\n")
        for invalid in ("v0.1.0", "workload/v0.1.0", "solver/v0.1.0/extra"):
            with self.subTest(tag=invalid), self.assertRaises(ValueError):
                release_version(invalid)
        with self.assertRaises(ValueError):
            release_notes("## [0.1.0]\nStable\n", version)

    @patch("package_release.write_notices")
    def test_archives_hidden_dlls_and_only_the_gui_with_a_valid_example(self, _notices):
        with tempfile.TemporaryDirectory() as working:
            root = Path(working)
            build = root / "build"
            libs = build / "_internal/ortools/.libs"
            libs.mkdir(parents=True)
            for path in (build / "RSHR-Draft.exe", build / "RSHR-Draft-CLI.exe", libs / "ortools.dll"):
                path.write_bytes(b"synthetic binary")

            path = build_release("solver/v0.1.0-alpha.1", build, root / "release")
            with ZipFile(path) as archive:
                self.assertIn("RSHR-Draft/_internal/ortools/.libs/ortools.dll", archive.namelist())
                self.assertNotIn("RSHR-Draft/RSHR-Draft-CLI.exe", archive.namelist())
                export = json.loads(archive.read("RSHR-Draft/Пример/Учебное расписание.json"))
                rules = json.loads(archive.read("RSHR-Draft/Пример/Учебные правила.json"))
            report = inspect_export(export, rules, "example", "template")
            self.assertEqual(report["status"], "ready", report["errors"])
            self.assertEqual(report["stats"]["requiredOccurrences"], 2)
            self.assertEqual(report["stats"]["placedLinkedOccurrences"], 1)
