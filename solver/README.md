# RSHR draft companion

The portable Windows x64 alpha provides a window for automatic draft scheduling.
It reads an RSHR JSON export, a separately prepared rule snapshot (see
[CONTRACT.md](CONTRACT.md)), and a selected lesson list. It saves the draft
to a **new** export containing a separate technical timetable version. See
[the changelog](CHANGELOG.md) for user-facing changes.

Install for local development with Python 3.11 or newer:

```bash
python -m pip install -e ./solver
python -m unittest discover -s solver/tests -v
python -m draft_solver.cli inspect --export timetable.json --rules rules.json --lesson-list-id LIST_ID
python -m draft_solver.cli solve --export timetable.json --rules rules.json --lesson-list-id LIST_ID --output draft-result.json --checkpoint-dir draft-checkpoint --max-seconds 3600 2> draft-progress.jsonl
python -m draft_solver.cli prepare-rules --export timetable.json --teachers teachers.xlsx --rooms rooms.xlsx --parallels grades.xlsx --output rules.json --review rules-review.json
python -m draft_solver.cli review-input --export timetable.json --lesson-list-id LIST_ID --version-id VERSION_ID --rule-review rules-review.json --output input-review.md
python -m draft_solver.cli preview-export --export timetable.json --rules rules.json --result draft-result.json --name "Пробный черновик" --output preview-timetable.json
```

Use `--version-id VERSION_ID` to complete a template or technical schedule.
The default `preserve` mode locks all existing lessons; `--mode rearrange`
allows moving existing school lessons while keeping partner classes fixed.
The solver rejects unlinked lessons, surplus placements, incomplete partner
classes, missing rules, and broken group links. Supplemental requirements in
the rule snapshot explicitly cover lessons outside the selected list.
If inspection shows old IDs with unique exact matches, use
`--reconcile-stale-ids` to include them. The result records every such mapping.
Unknown or ambiguous lessons still block the calculation.

The time limit covers finding lesson times, assigning rooms, and improving the
draft. A feasibility pass starts with all mandatory rules and reserves time to
check rooms. Once there is a complete validated draft, the solver uses the
remaining time to improve it. It reports phase changes and candidate summaries
as JSON lines on standard error. With `--checkpoint-dir`, the solver writes
`best.json` in a new directory as soon as validation passes and replaces it
atomically when it finds a better result. This file can be used with
`preview-export`, including if the calculation is interrupted. Keep the final
`--output` path separate from the checkpoint files.

To try a bounded screened repair on an existing version, add
`--version-id VERSION_ID --mode rearrange --repair-seconds SECONDS --repair-min-moves MOVES`.
The solver first validates and saves the whole-grid draft. If that draft moves
at least `MOVES` lessons, repair tries to retain existing times on unaffected
class-days. It can widen the scope and check a new room assignment within
`SECONDS` and the overall time limit. Whole-grid optimization can then use the
remaining time. Both paths use the same quality score, independent validation
and checkpoint. With repair enabled, omitting `--checkpoint-dir` saves
`best.json` in a new directory beside the output, named after the output file
with `.checkpoint` appended. Choose a cap and movement threshold for each
experiment.

`prepare-rules` takes the teacher, room and grade-band spreadsheets in the
layouts supplied for this feature. It checks all teacher names and room codes
against the export and reports changed teacher bans, subjects with no extra
table rule, rooms marked `нет`, and free-form teacher room preferences. A private optional `--policy policy.json`
adds approved exceptions or subject-time rules. The generated JSON and review
contain school data and must stay outside the public repository. `review-input`
produces a separate human-readable comparison of the selected list with an
existing template or technical version; it suggests only unique subject and
teacher transfers and never changes the source.

The optional policy may require a subject to use only named rooms in the
school's own classes. This is a hard rule in both room assignment and final
validation; fixed partner-class lessons keep their existing rooms.

The first solver implements exact coverage, teacher time bans and collisions,
class and paired-group gaps, reciprocal parallel groups, teacher daily limits, subject limits
and required pairs, room eligibility and capacity. It has a configurable
search time and an independent final validator. Its quality objective is
preliminary. Advisory teacher limits and gap preferences are stored but not
yet optimised. Dedicated web import, in-app rule storage and editing, and Windows packaging
verification remain before anyone can use it in the production workflow.
The optional policy can also restrict a teacher to one listed grade per day
for a named subject; the validator checks this after solving.

`build_windows.ps1` creates a one-folder PyInstaller build on Windows with
Python 3.11 in the build environment. The bundle includes a Russian quick-start
guide, `PROCHITAI.txt`. After extracting the artifact, keep the executable and
`_internal` together. Open `RSHR-Draft.exe` to choose an export and an approved
rules file, check the selected version, run the calculation and save a draft
for an isolated РШР session. The companion keeps the input snapshot and best
checkpoint in a separate run folder. The console commands remain available
through `RSHR-Draft-CLI.exe`.

Build and test previews locally on Windows with `./solver/build_windows.ps1`.
Its smoke tests check the packaged window and run a relocated CLI through
blank-grid and completion scenarios without Python on the search path. Keep
the whole output folder when packaging a local preview, including
`ortools/.libs`. Test the extracted archive on Windows 10 x64 before sharing it.
Use **Сохранить диагностику…** in the window to export DLL inventory and load
checks, along with the last background failure. It does not record timetable
or rules contents.

Publish an approved version by pushing its `solver/vX.Y.Z` tag, with a matching
entry in [the changelog](CHANGELOG.md). The release workflow builds Windows x64,
packages the desktop app and a synthetic example, and tests the extracted ZIP
before publishing it. A prerelease suffix such as `-alpha.1` marks it as an
alpha release. Keep local preview ZIPs for direct stakeholder handoff.

`preview-export` accepts only a complete, independently valid result for the
exact export and rule snapshot that produced it. It adds a technical timetable
version to a new export file without changing the source. Open the output in a
separate browser session for review. The ordinary **Открыть файл** action
replaces that browser session's data, so this is not yet a live-data import.
