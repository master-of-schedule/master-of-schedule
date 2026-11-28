import { describe, expect, it } from 'vitest';
import { useDataStore } from '@/stores/dataStore';
import { hasBackupRelevantDataChange } from './backupTracking';

describe('hasBackupRelevantDataChange', () => {
  it('marks a teacher edit but ignores a database reload', () => {
    const old = { ...useDataStore.getState(), isLoaded: true };
    const edited = { ...old, teachers: { ...old.teachers, 'Учитель А': { id: 't1', name: 'Учитель А', subjects: [], bans: {} } } };
    expect(hasBackupRelevantDataChange(old, edited)).toBe(true);
    expect(hasBackupRelevantDataChange({ ...old, isLoaded: false }, edited)).toBe(false);
  });
});
