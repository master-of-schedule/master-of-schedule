# Automatic draft timetable: implementation plan

Status: proposed. The feasibility experiment is complete; no generator has been added to the app.

## What the experiment established

- A local constraint solver can place a full, realistic timetable while preserving selected existing lessons. A separate room assignment and an independent check found no violations of the rules represented in the experiment.
- The solver also worked from a standalone `index.html` opened with `file://` in Chromium, using an inline classic worker and one solver thread. This has not yet been verified in Microsoft Edge on Windows or in Tauri.
- A contradictory pair requirement and teacher daily limit prevented a solution under the original inputs. The agreed rule is that the required consecutive pair may exceed that teacher's one-lesson-per-class daily limit. The app needs a general, visible way to express such an exception; it must not contain a school-specific special case.
- A complete timetable is not automatically a good timetable. The first results introduced class and teacher gaps. Quality optimisation and a review screen are required before a stakeholder preview.
- The experiment started from existing lesson placements and kept parallel lessons in their existing bundles. Building a template from an incomplete or empty list still needs its own verification.

## Product behaviour

1. A user chooses a lesson list and starts **Create draft** from a new template. Existing partner lessons or other explicitly protected placements may be used as fixed input.
2. For an unfinished timetable, the first run keeps every existing placement. If that cannot fit all remaining lessons, the app explains why and offers a separate run that may move existing placements. It shows each move before the user accepts the result.
3. The calculation runs separately from the editor. The user sees elapsed time, placed lesson count, best quality so far, and a Cancel action. A time limit or cancellation preserves the best verified result and states whether completeness was proved, disproved, or remains unknown.
4. The result opens as a preview with unplaced lessons, mandatory-rule violations or approved exceptions, changed placements, new gaps, and room changes. Accept creates a separate version; dismissal leaves current data untouched.
5. Manual editing and weekly schedules show warnings for the new rules. They do not silently move or delete existing lessons.

## Data and rule model

- Teacher rules: existing time bans; maximum lessons in the same class per day; advisory total daily limit and gap limits; allowed rooms by subject and preferred rooms by subject.
- Room rules: capacity, simultaneous class count, allowed subjects, preferred subjects. Missing capacity remains unlimited. A group uses half the class size rounded up.
- Grade-band subject rules: preferred days, latest period, daily maximum and minimum, and minimum consecutive pairs. Store severity explicitly for every rule.
- Rule tables are shared by all lesson lists. A timetable version remains linked to one lesson list. The generator reads an immutable snapshot of that list and the shared rules.
- Parallel coexistence comes only from the Groups table. Import and preflight report missing or inconsistent group links; the solver does not infer pairs from names.
- Model approved exceptions as data tied to a precise rule and scope, with a reason shown in the result. The required-pair exception must be represented here, without hardcoded names or class identifiers.
- Use exact subject names or explicit user-approved aliases. Import reports unknown subjects and rooms instead of silently guessing a match.
- Add migrations for IndexedDB and JSON exports. Older exports load with empty optional rule fields; all existing versions and lesson-list links remain intact. Update Excel import/export for the new columns and tables.

## Computation and quality

1. **Preflight:** validate references, group links, protected placements, room capacities, and elementary contradictions between mandatory rules. Show actionable messages before a long run.
2. **Hard feasibility:** place every eligible lesson without breaking mandatory rules. Protected placements remain fixed. Distinguish a proved conflict from a time limit with no answer.
3. **Rooms:** assign rooms with subject, capacity and simultaneous-class limits. The time and room stages must feed back into each other when a time solution has no room solution; do not present such a result as complete.
4. **Partial result:** if a full solution is proved impossible, maximize placed lessons under the mandatory rules and explain the limiting rules and unplaced lessons. Existing protected lessons stay fixed.
5. **Quality:** after hard feasibility, prefer fewer class gaps, teacher gaps, changes to previously placed lessons, room moves, teacher room transitions, and advisory-rule warnings. Use a documented priority order, then benchmark the trade-offs on synthetic and private realistic data before fixing weights.
6. **Final check:** an independent pure validator checks the complete candidate before preview or save. The same rule definitions drive manual warnings, final validation, and solver input.

## Browser and desktop delivery

- Keep solving inside the user's device. The browser path must work from a standalone `index.html` opened as a file, with no server or network call. Run the solver in a worker so editing remains responsive and cancellation is possible.
- The browser proof used a community WebAssembly build of CP-SAT. Before adopting it, reproduce the full model in TypeScript, verify cancellation and memory use, and test the built file in Microsoft Edge on Windows 10 and in Tauri.
- The proof-of-concept HTML was much larger than the current app because it embedded the solver. Measure release size and loading time; investigate compression or a different packaging approach without losing the standalone-file workflow.
- Keep solver and data import code isolated from React components. The UI receives progress and candidate snapshots through a narrow worker interface.

## Delivery sequence and gates

1. Add rule types, editors, Excel import, persistence migrations, and preflight checks. Test old-file migration and round trips.
2. Build the shared validator and synthetic fixtures for groups, two teachers, unavailable rooms, missing sizes, mandatory pairs, protected lessons, and contradictory rules. Verify manual and weekly warnings.
3. Port the feasibility model to the browser worker. First prove complete and partial results on synthetic cases; then test the private realistic dataset without committing its contents.
4. Add room feedback, quality objectives, cancellation, progress, and the result preview. Verify that cancellation and dismissal do not mutate the current timetable.
5. Run the full test suite and production build. Test the standalone file in Edge and the Tauri build, including reload and JSON export/import. Measure solve time, memory, file size, class/teacher gaps, and placement changes before a preview is sent.

## Open input

- Concrete teacher-and-subject allowed-room mappings have not been supplied. The feasibility experiment used room rules and teachers' preferred rooms; additional mandatory mappings may change the result.
- The quality priority order above needs review. In particular, decide how strongly preserving prior placements should rank against removing class and teacher gaps when the user has authorised a rearrangement.
