import { describe, expect, it, vi } from 'vitest';
import { exitAfterConfirmedSave, type SaveResult } from './saveExit';

describe('exitAfterConfirmedSave', () => {
  it.each<SaveResult>(['cancelled', 'download-started', 'failed'])(
    'keeps the app open after %s', async result => {
      const exit = vi.fn(async () => {});
      expect(await exitAfterConfirmedSave(async () => result, exit)).toBe(false);
      expect(exit).not.toHaveBeenCalled();
    },
  );

  it('exits after a completed write', async () => {
    const exit = vi.fn(async () => {});
    expect(await exitAfterConfirmedSave(async () => 'saved', exit)).toBe(true);
    expect(exit).toHaveBeenCalledOnce();
  });

  it('does not exit when writing throws', async () => {
    const exit = vi.fn(async () => {});
    await expect(exitAfterConfirmedSave(async () => { throw new Error('write failed'); }, exit))
      .rejects.toThrow('write failed');
    expect(exit).not.toHaveBeenCalled();
  });
});
