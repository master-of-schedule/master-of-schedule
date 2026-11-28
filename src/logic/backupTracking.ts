import type { useDataStore } from '@/stores/dataStore';

type DataState = ReturnType<typeof useDataStore.getState>;

/** Reloads and archive viewing are not edits; successful reference-data mutations are. */
export function hasBackupRelevantDataChange(previous: DataState, current: DataState): boolean {
  return previous.isLoaded && current.isLoaded && !current.isReadOnlyYear && (
    previous.teachers !== current.teachers ||
    previous.rooms !== current.rooms ||
    previous.classes !== current.classes ||
    previous.groups !== current.groups ||
    previous.lessonRequirements !== current.lessonRequirements ||
    previous.lessonLists !== current.lessonLists ||
    previous.customSubjects !== current.customSubjects ||
    previous.gapExcludedClasses !== current.gapExcludedClasses ||
    previous.daysPerWeek !== current.daysPerWeek ||
    previous.lessonsPerDay !== current.lessonsPerDay
  );
}
