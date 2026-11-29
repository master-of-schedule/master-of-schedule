import { describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  save: vi.fn(),
  create: vi.fn(),
  state: { revision: 1, sessionId: 1, versionId: 'v1', versionName: 'Шаблон', schedule: {},
    substitutions: [], temporaryLessons: [], lessonStatuses: {},
    acknowledgedConflictKeys: [], removedLessons: [], sickLeaves: [],
    versionType: 'template', lessonListId: 'autumn', mondayDate: null,
    versionDaysPerWeek: null, baseTemplateId: null, isDirty: true,
    markSaved: vi.fn() },
}));

vi.mock('@/db', () => ({ saveVersionSnapshot: mock.save, createVersion: mock.create }));
vi.mock('@/stores/scheduleStore', () => ({ useScheduleStore: { getState: () => mock.state } }));

import { saveCurrentVersion } from './saveCurrentVersion';

describe('saveCurrentVersion', () => {
  it('keeps a newer edit dirty when a delayed save finishes', async () => {
    let finish!: () => void;
    mock.save.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const pending = saveCurrentVersion();
    mock.state.revision = 2;
    finish();
    const result = await pending;
    expect(result.savedCurrentRevision).toBe(false);
    expect(mock.state.markSaved).toHaveBeenCalledWith('v1', 'Шаблон', 1, 1);
    expect(mock.save).toHaveBeenCalledWith('v1', expect.objectContaining({ name: 'Шаблон', schedule: {} }));
  });
});
