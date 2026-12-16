export interface NamedSaveTask {
  label: string;
  run: () => Promise<void>;
}

/** Commit the file only after the write succeeds and release the stream on failure. */
export async function writeFileContents(
  handle: FileSystemFileHandle,
  contents: string | Blob | (() => Promise<string>),
): Promise<void> {
  const writable = await handle.createWritable();
  try {
    await writable.write(typeof contents === 'function' ? await contents() : contents);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
}

/** Run optional autosaves independently so one broken folder cannot stop the rest. */
export async function runIndependentSaveTasks(tasks: NamedSaveTask[]): Promise<string[]> {
  const failed: string[] = [];

  for (const task of tasks) {
    try {
      await task.run();
    } catch {
      failed.push(task.label);
    }
  }

  return failed;
}
