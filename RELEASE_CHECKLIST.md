# Release checks — file saving and import

Use synthetic data for repeatable checks. Run the full test suites and production builds of both РШР and РН before a release.

## GitHub release tags

- `vX.Y.Z` builds and releases РШР.
- `workload/vX.Y.Z` builds and releases РН.
- `solver/vX.Y.Z` builds, tests and releases the Windows solver ZIP. Use a suffix such as `-alpha.1` for an alpha.

Push only the tags for products being released. GitHub builds the public assets from the corresponding tags.

## РШР: browser standalone HTML

1. On Windows, open the built `index.html` as a local file in an Edge profile without a Microsoft account. Edit a lesson without pressing «Сохранить действие», then press «Сохранить файл». In the file picker, check that the backup warning stays active until the file is written. In the download fallback, check that «Скачивание завершено» clears the warning only after confirmation and preserves newer changes.
2. Complete the browser save dialog. After a confirmed write, verify that the warning clears. Import the resulting JSON in a fresh browser profile and verify that the unsaved editor change is present. Check the named lesson list and version link as well.
3. Cancel the browser save dialog. The backup warning must remain. Change a teacher or lesson list, switch schedule versions, and check that the warning still remains.
4. Open «Экспорт» for a day with changes and replacements. Select a folder and use «Скачать для мессенджера» and the separate replacement download. Open the resulting PNGs. Repeat in Edge after revoking the folder permission. Denying permission must fall back to downloads, while allowing it again must restore writes to the selected folder.
5. Configure a separate JSON export folder. Check the contents of the resulting JSON, then deny access to that folder and run the messenger export again. Check that the other destinations still work and the failure is reported.

## РШР: desktop app

1. With an unsaved editor change, cancel «Сохранить файл». The editor and backup warning must remain.
2. Save to a writable location and import that file in a fresh profile. Verify the latest lesson and list link. A successful write may clear the backup warning; a failed write must not.
3. Try closing with an unsaved change. «Сохранить и выйти» must write the current version before exit. If the write fails, the app must remain open with the change marked unsaved.

## РН: browser and desktop

1. In the browser download fallback, «Сохранить файл» must report only that a download started and keep the unsaved indicator. With a confirmed File System Access write, it may report success.
2. In the desktop app, choose «Сохранить и выйти», then cancel the native save dialog. The app must remain open. Repeat with a simulated write failure, then with a successful write.
3. Import a valid backup, an old backup with `departments`, and a malformed backup. A malformed file must leave the current plan and assignments untouched.

## Cross-list copy

Copy a weekly schedule to a technical schedule linked to another lesson list, then copy that technical schedule back to a week. Verify that placed matching lessons link to the new list and that weekly removal, sick-leave, date, and base-template state from the old week did not carry into the technical copy.
