"""Package the public Windows release from a fresh build and a synthetic example."""

import argparse
import json
import re
import sys
from importlib.metadata import distributions
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from draft_solver.preflight import EXPORT_SCHEMA_VERSION


SOLVER_DIR = Path(__file__).resolve().parent
RELEASE_TAG = re.compile(r"solver/v(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?)")
ARCHIVE_ROOT = "RSHR-Draft"


def release_version(tag):
    match = RELEASE_TAG.fullmatch(tag)
    if not match:
        raise ValueError(f"Expected a solver release tag, got {tag!r}.")
    return match.group(1)


def release_notes(changelog, version):
    entries = re.split(r"(?m)^## \[([^\]]+)\][^\n]*\n", changelog)
    for heading, body in zip(entries[1::2], entries[2::2]):
        if heading == version and body.strip():
            return body.strip() + "\n"
    raise ValueError(f"No solver changelog entry for {version}.")


def example():
    class_name, teacher, subject, room = "5-а", "Учитель А", "Математика", "-101-"
    stamp = "2026-01-01T00:00:00Z"
    requirement = {"id": "math", "lessonListId": "example", "type": "class",
                   "classOrGroup": class_name, "subject": subject, "teacher": teacher, "countPerWeek": 2}
    lesson = {"id": "math-1", "requirementId": "math", "subject": subject, "teacher": teacher, "room": room}
    export = {
        "version": EXPORT_SCHEMA_VERSION,
        "exportedAt": stamp,
        "teachers": [{"id": "teacher", "name": teacher, "subjects": [subject], "bans": {}}],
        "rooms": [{"id": "classroom", "shortName": room, "fullName": "Учебный кабинет 101",
                   "capacity": 30, "multiClass": 1}],
        "classes": [{"id": "class", "name": class_name, "studentCount": 20}],
        "groups": [],
        "lessonRequirements": [requirement],
        "lessonLists": [{"id": "example", "name": "Учебный список"}],
        "scheduleVersions": [{"id": "template", "name": "Учебный шаблон", "type": "template",
                              "lessonListId": "example", "createdAt": stamp, "substitutions": [],
                              "schedule": {class_name: {"Пн": {"1": {"lessons": [lesson]}}}}}],
    }
    rules = {
        "format": "rshr-draft-rules", "version": 1,
        "teacherRules": {teacher: {"maxLessonsPerClassPerDay": 1}},
        "roomRules": {room: {"capacity": 30, "multiClass": 1, "allowedSubjects": [subject], "preferredSubjects": []}},
        "gradeSubjectRules": {"5": {subject: {"latestPeriod": 6, "maxPerDay": 1, "minConsecutivePairs": 0}}},
        "exceptions": [], "supplementalRequirements": [],
    }
    return export, rules


def write_notices(archive):
    base = Path(sys.base_prefix)
    for source, name in ((base / "LICENSE.txt", "Python.txt"),
                         (base / "tcl/tk8.6/license.terms", "Tcl-Tk.txt")):
        if source.is_file():
            archive.write(source, f"{ARCHIVE_ROOT}/Licenses/{name}")
    for distribution in distributions():
        for entry in distribution.files or ():
            if ".dist-info/" not in entry.as_posix():
                continue
            if entry.name.upper().startswith(("LICENSE", "NOTICE", "COPYING")):
                archive.write(distribution.locate_file(entry), f"{ARCHIVE_ROOT}/Licenses/{entry.as_posix()}")


def build_release(tag, build, output):
    version = release_version(tag)
    notes = release_notes((SOLVER_DIR / "CHANGELOG.md").read_text(encoding="utf-8"), version)
    executable = build / "RSHR-Draft.exe"
    runtime = build / "_internal"
    if not executable.is_file() or not (runtime / "ortools/.libs/ortools.dll").is_file():
        raise ValueError("Build the Windows solver and its OR-Tools runtime before packaging.")

    output.mkdir(parents=True, exist_ok=True)
    zip_path = output / f"rshr-solver-{version}-windows-x64.zip"
    with ZipFile(zip_path, "w", compression=ZIP_DEFLATED) as archive:
        archive.write(executable, f"{ARCHIVE_ROOT}/{executable.name}")
        for path in sorted(runtime.rglob("*")):
            if path.is_file():
                archive.write(path, f"{ARCHIVE_ROOT}/{path.relative_to(build).as_posix()}")
        guide = (SOLVER_DIR / "windows_preview_ru.txt").read_text(encoding="utf-8")
        archive.writestr(f"{ARCHIVE_ROOT}/ПРОЧИТАЙ.txt", guide.encode("utf-8-sig"))
        archive.write(SOLVER_DIR.parent / "LICENSE", f"{ARCHIVE_ROOT}/LICENSE.txt")
        write_notices(archive)
        for name, data in zip(("Учебное расписание.json", "Учебные правила.json"), example()):
            archive.writestr(f"{ARCHIVE_ROOT}/Пример/{name}", json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    (output / "release-notes.md").write_text(notes, encoding="utf-8")
    return zip_path.resolve()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("build", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    print(build_release(args.tag, args.build, args.output))
