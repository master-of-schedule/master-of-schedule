import { beforeEach, describe, expect, it, vi } from 'vitest';

const { exportToJson, add, toArray } = vi.hoisted(() => ({
  exportToJson: vi.fn(),
  add: vi.fn(),
  toArray: vi.fn(),
}));

vi.mock('./import-export', () => ({ exportToJson }));
vi.mock('./database', () => ({
  db: { backups: { add, orderBy: () => ({ reverse: () => ({ toArray }) }) } },
}));

import { createBackup } from './backup';

beforeEach(() => {
  vi.clearAllMocks();
  exportToJson.mockResolvedValue('{"version":"3.11"}');
  toArray.mockResolvedValue([]);
});

describe('createBackup', () => {
  it('includes the open editor snapshot before an import can replace the database', async () => {
    const activeVersion = { id: 'open-version', name: 'Unsaved editor', type: 'template' as const,
      lessonListId: 'autumn', createdAt: new Date(), schedule: {}, substitutions: [] };

    await createBackup('Импорт JSON', activeVersion);

    expect(exportToJson).toHaveBeenCalledWith(activeVersion);
    expect(add).toHaveBeenCalledWith(expect.objectContaining({
      reason: 'Импорт JSON', data: '{"version":"3.11"}',
    }));
  });
});
