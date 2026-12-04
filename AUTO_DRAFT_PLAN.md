# Automatic draft timetable: implementation plan

Status: proposed, with a new feasibility gate for the no-class-gap requirement. No generator has been added to the app.

## What the experiment established

- A local constraint solver can place a full, realistic timetable while preserving selected existing lessons. With zero gaps required in regular classes, the native experiment again placed every lesson and assigned rooms; an independent check found no violations of the modelled mandatory rules.
- A weaker model that allowed class gaps solved from a standalone `index.html` opened with `file://` in Chromium, using an inline classic worker and one solver thread. The new zero-gap model did not return a candidate within five minutes in two browser formulations. These were short diagnostic runs, not the intended production time limit; a longer browser run remains to be tested. Microsoft Edge on Windows and Tauri have not been tested.
- A contradictory pair requirement and teacher daily limit prevented a solution under the original inputs. The agreed rule is that the required consecutive pair may exceed that teacher's one-lesson-per-class daily limit. The app needs a general, visible way to express such an exception; it must not contain a school-specific special case.
- A complete timetable is not automatically an acceptable timetable. Stakeholder feedback makes **zero class gaps a mandatory condition**, not a quality preference. The first native zero-gap result moved most occupied cells; a five-minute attempt to minimize movement found no candidate. Teacher gaps and other preferences still need optimisation.
- The experiment started from existing lesson placements and kept parallel lessons in their existing bundles. Building a template from an incomplete or empty list still needs its own verification. Protected partner classes contain deliberately incomplete schedules. The user confirmed that their placements stay fixed and the no-gap rule applies to the school's own classes only.
- A staged experiment preserves each own class's existing occupied periods, so gaps cannot appear. In a standalone browser, all 38 independent class subproblems solved in 12 seconds and moved only 66 occupied cells, but their combined result had 59 teacher collision slots. A browser global repair of another locally generated first stage found a complete time assignment in 38 seconds; room assignment and independent validation passed, but it moved 526 cells. Native optimisation of that same repair model found a valid result with 207 cell moves and 83 room changes in two minutes.
- Freezing every class-day without an immediate teacher collision proved too rigid for one browser-generated first stage. A conflict-core check showed that releasing just one additional day restored feasibility on this dataset. The adaptive rule needs tests on other first-stage outcomes and incomplete schedules before it can be treated as reliable.
- A later standalone-browser trial solved all 38 class subproblems in 11 seconds, identified a 44-day conflict core in seven seconds, and completed the joint assignment after releasing one additional class-day. The first complete result moved 489 cells; assigning all 1,562 rooms and independently checking every modelled mandatory rule succeeded. A separate browser search with a hard limit of 300 moves found a complete, validated result in 55 seconds. Ten minutes of continuous browser optimisation produced a weaker 354-move result. Native optimisation reached 169 moves with 87 room changes in two minutes, but that quality has not yet been reproduced in the browser.
- Prescribing an evenly balanced, gapless daily pattern for every class was infeasible even though each class could be scheduled separately. A flexible no-gap native model selected its own daily lengths, placed all lessons in about 12 seconds, assigned rooms, and passed independent validation. The corresponding long browser test is pending. With half the own-class lessons protected from a valid timetable, native completion succeeded; with half protected from the original timetable, the model was immediately infeasible because the source already violates mandatory rules. This confirms the need for preflight and an explicit choice to release existing placements.
- The standalone browser file containing the solver is about 25 MB versus about 1.1 MB for the current app file. In the ten-minute optimisation trials, candidate callbacks reached the page only when the solve finished; progress and cancellation need an explicitly tested bounded-run design or a different execution path. The current probes still construct models and assign rooms outside the browser, so they do not prove the full product workflow.

## Product behaviour

1. A user chooses a lesson list and starts **Create draft** from a new template. Existing partner lessons or other explicitly protected placements may be used as fixed input.
2. For an unfinished timetable, the first run keeps every existing placement. If that cannot fit all remaining lessons, the app explains why and offers a separate run that may move existing placements. It shows each move before the user accepts the result.
3. The calculation runs separately from the editor. The user sees elapsed time, placed lesson count, best quality so far, and a Cancel action. It may keep improving a valid draft for roughly an hour when useful; five minutes is not a product cutoff. Use bounded solve stages or another verified mechanism to expose intermediate candidates, since the current browser runtime delivered callback events only after a long solve returned. A user-selected time limit or cancellation preserves the best verified result and states whether completeness was proved, disproved, or remains unknown.
4. The result opens as a preview with unplaced lessons, mandatory-rule violations or approved exceptions, changed placements, teacher gaps, and room changes. A full result with any class gap cannot be offered as a valid draft. Accept creates a separate version; dismissal leaves current data untouched.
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
2. **Hard feasibility:** place every eligible lesson without breaking mandatory rules, including zero gaps in every own class's daily schedule. Partner-class placements remain fixed and are exempt from the no-gap check because their supplied timetable is intentionally incomplete. Distinguish a proved conflict from a time limit with no answer.
3. **Rooms:** assign rooms with subject, capacity and simultaneous-class limits. The time and room stages must feed back into each other when a time solution has no room solution; do not present such a result as complete.
4. **Partial result:** if a full solution is proved impossible, maximize placed lessons under the mandatory rules, including no gaps among placed lessons of each own class, and explain the limiting rules and unplaced lessons. Existing protected lessons stay fixed.
5. **Quality:** after hard feasibility, prefer fewer teacher gaps, changes to previously placed lessons, room moves, teacher room transitions, and advisory-rule warnings. Class gaps cannot be traded against any preference. Use a documented priority order, then benchmark the remaining trade-offs on synthetic and private realistic data before fixing weights.
6. **Final check:** an independent pure validator checks the complete candidate before preview or save. The same rule definitions drive manual warnings, final validation, and solver input.

## Browser and desktop delivery

- Keep solving inside the user's device. The browser path must work from a standalone `index.html` opened as a file, with no server or network call. Run the solver in a worker so editing remains responsive and cancellation is possible.
- The browser proof used a community WebAssembly build of CP-SAT. Before adopting it, reproduce the full model in TypeScript, verify cancellation and memory use, and test the built file in Microsoft Edge on Windows 10 and in Tauri.
- The proof-of-concept HTML was much larger than the current app because it embedded the solver. Measure release size and loading time; investigate compression or a different packaging approach without losing the standalone-file workflow.
- Benchmark a full browser run lasting up to roughly an hour, as the stakeholder accepts this when the result is good. Keep the time budget configurable rather than hard-coding five minutes or one hour. Treat a complete, zero-gap browser result with a usable quality score as a prerequisite to wider app integration. A native-only result or a five-minute browser timeout is insufficient evidence either way.
- Keep solver and data import code isolated from React components. The UI receives progress and candidate snapshots through a narrow worker interface.

## Delivery sequence and gates

1. **Feasibility gate:** run and improve the browser solver model against the private realistic dataset for up to roughly an hour. Test a robust path from independent class proposals through coupled teacher repair, room assignment, and quality improvement; a particular first-stage result must not make the repair fail. Also test a flexible class-day shape for a blank template and completion of an incomplete timetable. It must find a complete, zero-gap timetable with rooms and usable quality; validate that result independently. Record time to first valid draft, quality over time, teacher gaps, room changes, peak memory, and single-file size. If this longer test fails, diagnose or change the approach before wider app integration.
2. Add rule types, editors, Excel import, persistence migrations, and preflight checks. Test old-file migration and round trips.
3. Build the shared validator and synthetic fixtures for groups, two teachers, unavailable rooms, missing sizes, mandatory pairs, protected lessons, own-class gap rejection, partner-class gap exemption, and contradictory rules. Verify manual and weekly warnings.
4. Integrate the browser worker, partial results, room feedback, quality objectives, cancellation, progress, and result preview. Verify that cancellation and dismissal do not mutate the current timetable.
5. Run the full test suite and production build. Test the standalone file in Edge and the Tauri build, including reload and JSON export/import. Reject every candidate with an own-class gap; measure solve time, memory, file size, teacher gaps, and placement changes before a preview is sent.

## Open input

- Concrete teacher-and-subject allowed-room mappings have not been supplied. The feasibility experiment used room rules and teachers' preferred rooms; additional mandatory mappings may change the result.
- The quality priority order above needs review. Class gaps are forbidden; the remaining trade-off is how strongly to preserve prior placements versus reducing teacher gaps and other advisory issues when the user has authorised a rearrangement.
