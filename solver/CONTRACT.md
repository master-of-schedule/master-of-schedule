# Native draft companion: input contract

This is the first internal contract, not yet a stakeholder deliverable. The
companion accepts an RSHR JSON export (`ExportData` schema 3.11), a selected
lesson-list ID, an optional template/technical version ID, and a separate rule
snapshot. The app does not yet export all the new rule fields, so **the export
alone is insufficient input**. A later data-model migration will make those
rules part of the normal app export.

The `inspect` command reports whether those inputs are usable. The
solver must create occurrences from `lessonRequirements.countPerWeek`, never
from the occupied grid. Existing grid cells are reconciled with those
occurrences by requirement ID. Unlinked lessons, surplus placements, and
missing group links are reported explicitly. Intentionally unlisted lessons
must be supplied as supplemental requirements; they are not inferred from
subject names.

## Rule snapshot v1

```json
{
  "format": "rshr-draft-rules",
  "version": 1,
  "teacherRules": {
    "Example Teacher": {
      "bans": {"Пн": [2, 3]},
      "maxLessonsPerClassPerDay": 1,
      "maxLessonsPerDay": 6,
      "maxConsecutiveGaps": 2,
      "maxGapsPerDay": 2
    }
  },
  "roomRules": {
    "-101-": {
      "capacity": 30,
      "multiClass": 1,
      "allowedSubjects": ["Mathematics"],
      "preferredSubjects": [],
      "manualOnly": false
    }
  },
  "subjectRoomRules": {
    "Physical Education": {"allowedRooms": ["Gym"]}
  },
  "gradeSubjectRules": {
    "5": {
      "Mathematics": {
        "latestPeriod": 6,
        "maxPerDay": 2,
        "minConsecutivePairs": 0,
        "minPerDay": 1,
        "preferredDays": ["Вт"],
        "preferredPeriods": [1]
      }
    }
  },
  "exceptions": [
    {
      "kind": "teacherClassDayMax",
      "teacher": "Example Teacher",
      "className": "5A",
      "limit": 2,
      "reason": "Required consecutive pair"
    }
  ],
  "teacherSubjectGradeDayExclusive": [
    {"subject": "Work", "grades": ["5", "6"]}
  ],
  "supplementalRequirements": []
}
```

`allowedSubjects: []` means no subject restriction. `capacity: null`
means no stated capacity limit. An exception changes only the named rule for
the named teacher and class; it never waives teacher overlap or time bans.
`subjectRoomRules` is an optional hard restriction for the school's own
classes: every automatically assigned lesson of the named subject must use
one of the listed room codes. The codes must exist in `roomRules`. A blank
room's `allowedSubjects` list does not override this subject-level rule.
Existing fixed partner-class lessons retain their rooms, including rooms
outside this list. The independent validator checks the restriction before
preview export. If an own-class source lesson is locked in an incompatible
room, `preserve` mode stops with an explanation directing the user to
`rearrange` mode.
Each `teacherSubjectGradeDayExclusive` entry prevents a teacher from teaching
the named subject in more than one listed grade on the same day. The field is
optional; it applies to both primary and second teachers and is checked again
after solving. It is supplied by the reviewed policy, not inferred from a
previous timetable.
All limits are positive integers where present. Supplemental requirements
use the ordinary lesson-requirement fields and may add `allowedDays`. Existing
source lessons with obsolete requirement IDs can be reconciled only when their
class/group (resolved through the Groups table), subject, and both teachers
match exactly one requirement. `inspect` reports that count. `solve` requires
an explicit `--reconcile-stale-ids` option before applying those matches and
records each mapping in the result. Ambiguous matches remain blocked.

`prepare-rules` reads the three supplied workbook layouts and emits a rule
snapshot plus a review file. Blank subject/grade pairs become explicit empty
rules. Teacher bans from the workbook are included in the snapshot; differences
from an older RSHR export are reported and the solver uses the snapshot. A
room marked `нет` in its mandatory-subject column becomes `manualOnly`: existing
fixed lessons may stay there, but new automatic placements cannot choose it.
This interpretation remains a stakeholder decision before delivery. The
separate optional policy file represents approved exceptions and subject-time
rules; no school names or exceptions are embedded in source code.

Teacher daily and gap limits and grade daily minima are advisory data in the
snapshot. The current solver scores preferred days and periods, but the other
advisory limits are not yet part of quality optimisation.
Teacher room entries that are not an exact room code are retained as
`preferredRoomText` and listed in the review. The solver does not guess how
free-form or subject-specific text maps to rooms.

## Inspection output

`inspect` emits JSON with `status`, `errors`, `warnings`, `stats`, and a
SHA-256 `sourceFingerprint` of the selected list, its requirements, relevant
reference data, optional source version, and rule snapshot. It does not
change either input file. Missing requirements in an unfinished version are
reported as counts; invalid group links, missing grade-subject rules, or an
incompatible schema block solving. Every exported teacher and room needs an
explicit rule entry. An empty grade-subject object explicitly means no
additional rule for that pair.

## Result contract v1

`solve` writes `rshr-draft-result` version 1 to a new file. It carries the
source fingerprint, selected list/version IDs, mode, status (`complete`,
`blocked`, `infeasible`, `unknown`, or `cancelled`), the reviewed reconciliation
mapping if requested, and one room-assigned
placement per occurrence for a complete result. Each placement identifies
an occurrence as `requirementId#ordinal`, plus a zero-based 0–39 slot and a
room short name. The result is independently validated before `complete` is
reported. `unknown` means the calculation ran out of time or retries; it is
not proof that no timetable exists. Neither input file is modified, and an
existing result file is never overwritten.

`--checkpoint-dir` creates a new directory and atomically publishes
`best.json` there on each improvement after independent validation. The
checkpoint is a complete v1 result and uses the same source fingerprint and
reconciliation as the final file. A timeout or cancellation after the first
validated draft returns status `complete` with that draft and a `stopReason`.
Before any validated draft, the status reflects the failure or interruption.
Progress events are JSON lines on standard error. They report the phase, elapsed
time, attempt number, and aggregate quality metrics when a new best is saved.
The first and best validated results have separate elapsed times in the result.

A complete result must have no internal windows for the school's own classes
or for either member of a paired group. A group window means an absent partner
has a whole-class or its own group lesson before and after a single-group
lesson on the same day. The Groups table supplies the pairs. Fixed partner
classes are exempt from the no-window rule. The independent validator checks
both kinds of windows before accepting a result or creating a preview export.

This is still an internal experimental format. The web app cannot import a
raw result yet. `preview-export` rechecks the fingerprint, reconciliation
records and every placement against the same source export and rule snapshot,
then writes a **new** RSHR JSON export with one added technical version linked
to the existing lesson list. Open that file only in an isolated browser
session for preview: ordinary `Открыть файл` replaces the browser's current
database. The original source and result files are never changed, and an
existing preview output is never overwritten. A separate live-data import
must compare the result against current app data and rules before creating a
version there. The current general file-transfer flow copies lesson lists and
is unsuitable for this result. Progress and verified partial results remain
pending. Preview export currently blocks jobs with supplemental requirements,
because the app cannot link those extra occurrences to its selected lesson
list without a reviewed import design.
