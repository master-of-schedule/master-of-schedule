import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockDb = vi.hoisted(() => ({
  versions: {
    toArray: vi.fn(),
    get: vi.fn(),
    add: vi.fn(),
    update: vi.fn(),
  },
  lessonRequirements: { toArray: vi.fn() },
  settings: {},
}));

vi.mock('@/db/database', () => ({
  db: mockDb,
  updateSettings: vi.fn(),
}));

import { duplicateVersion, findVersionsUsingSubject, saveVersionSnapshot } from './versions';

beforeEach(() => {
  vi.clearAllMocks();
  mockDb.lessonRequirements.toArray.mockResolvedValue([]);
});

describe('saveVersionSnapshot', () => {
  it('writes name and schedule in one record update and rejects a missing version', async () => {
    const snapshot = { name: 'Шаблон', schedule: {}, substitutions: [], temporaryLessons: [],
      lessonStatuses: {}, acknowledgedConflictKeys: [], removedLessons: [], sickLeaves: [] };
    mockDb.versions.update.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    await saveVersionSnapshot('v1', snapshot);
    expect(mockDb.versions.update).toHaveBeenCalledWith('v1', snapshot);
    expect(mockDb.versions.update).toHaveBeenCalledTimes(1);
    await expect(saveVersionSnapshot('missing', snapshot)).rejects.toThrow('Version not found');
  });
});

describe('duplicateVersion', () => {
  it('copies a technical schedule to another lesson list and remaps matching lessons', async () => {
    const source = {
      id: 'technical-autumn', name: 'Осеннее техническое', type: 'technical' as const,
      lessonListId: 'autumn', createdAt: new Date('2026-01-01'), substitutions: [],
      schedule: { '5а': { Пн: { 1: { lessons: [{
        id: 'placed', requirementId: 'autumn-req', subject: 'Математика',
        teacher: 'Учитель А', room: '101',
      }] } } } },
    };
    mockDb.versions.get.mockResolvedValue(source);
    mockDb.versions.add.mockResolvedValue('copy-id');
    mockDb.lessonRequirements.toArray.mockResolvedValue([
      { id: 'autumn-req', lessonListId: 'autumn', type: 'class', classOrGroup: '5а',
        subject: 'Математика', teacher: 'Учитель А', countPerWeek: 1 },
      { id: 'spring-req', lessonListId: 'spring', originRequirementId: 'autumn-req',
        type: 'class', classOrGroup: '5а', subject: 'Математика', teacher: 'Учитель А', countPerWeek: 1 },
    ]);

    const copy = await duplicateVersion('technical-autumn', 'Весеннее техническое', 'technical',
      undefined, undefined, undefined, 'spring');

    expect(copy.lessonListId).toBe('spring');
    expect(copy.schedule['5а'].Пн?.[1]?.lessons[0].requirementId).toBe('spring-req');
    expect(source.schedule['5а'].Пн[1].lessons[0].requirementId).toBe('autumn-req');
  });

  it('copies acknowledged conflicts with a technical schedule into its weekly copy', async () => {
    const source = {
      id: 'technical-1', name: 'Техническое', type: 'technical' as const,
      createdAt: new Date('2026-01-01'), schedule: {}, substitutions: [],
      temporaryLessons: [], removedLessons: [], sickLeaves: [],
      acknowledgedConflictKeys: ['force_override_ban|Пн|1|Учитель'],
    };
    mockDb.versions.get.mockResolvedValue(source);
    mockDb.versions.add.mockResolvedValue('copy-id');

    const copy = await duplicateVersion('technical-1', 'Неделя', 'weekly', new Date('2026-09-28'));

    expect(copy.acknowledgedConflictKeys).toEqual(source.acknowledgedConflictKeys);
    expect(copy.acknowledgedConflictKeys).not.toBe(source.acknowledgedConflictKeys);
    expect(mockDb.versions.add).toHaveBeenCalledWith(expect.objectContaining({
      type: 'weekly', acknowledgedConflictKeys: source.acknowledgedConflictKeys,
    }));
  });
});

describe('findVersionsUsingSubject', () => {
  it('returns versions that contain the subject in schedule slots', async () => {
    mockDb.versions.toArray.mockResolvedValue([
      {
        id: 'v-1',
        name: 'Техническое',
        type: 'technical',
        createdAt: new Date('2026-01-01'),
        schedule: {
          '10а': {
            Пн: {
              1: {
                lessons: [
                  { id: 'l-1', requirementId: 'r-1', subject: 'Математика', teacher: 'Иванова Т.С.', room: '-101-' },
                ],
              },
            },
          },
        },
        substitutions: [],
        temporaryLessons: [],
      },
      {
        id: 'v-2',
        name: 'Шаблон',
        type: 'template',
        createdAt: new Date('2026-01-02'),
        schedule: {},
        substitutions: [],
        temporaryLessons: [],
      },
    ]);

    const result = await findVersionsUsingSubject('Математика');

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: 'v-1', name: 'Техническое' });
  });

  it('returns versions that contain the subject in temporary lessons', async () => {
    mockDb.versions.toArray.mockResolvedValue([
      {
        id: 'v-1',
        name: 'На неделю',
        type: 'weekly',
        createdAt: new Date('2026-01-01'),
        schedule: {},
        substitutions: [],
        temporaryLessons: [
          { id: 'temp-1', type: 'class', classOrGroup: '10а', subject: 'Проект', teacher: 'Петров П.П.', countPerWeek: 1 },
        ],
      },
    ]);

    const result = await findVersionsUsingSubject('Проект');

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: 'v-1', name: 'На неделю' });
  });
});
