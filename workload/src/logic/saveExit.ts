export type SaveResult = 'saved' | 'cancelled' | 'download-started' | 'failed';

/** Exit only after a file write has actually completed. */
export async function exitAfterConfirmedSave(
  save: () => Promise<SaveResult>,
  exit: () => Promise<void>,
): Promise<boolean> {
  if (await save() !== 'saved') return false;
  await exit();
  return true;
}
