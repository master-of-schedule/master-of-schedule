import type { Version } from '@/types';
import type { useScheduleStore } from '@/stores/scheduleStore';
import { generateId } from '@/utils/generateId';

type EditorState = ReturnType<typeof useScheduleStore.getState>;

/** Capture the current editor before the asynchronous database export begins. */
export function captureEditorBackup(state: EditorState): Version | undefined {
  if (!state.isDirty) return undefined;
  return {
    id: state.versionId ?? generateId('backup-version'),
    name: state.versionName,
    type: state.versionType,
    lessonListId: state.lessonListId,
    createdAt: new Date(),
    mondayDate: state.mondayDate ?? undefined,
    daysPerWeek: state.versionDaysPerWeek ?? undefined,
    baseTemplateId: state.baseTemplateId ?? undefined,
    schedule: state.schedule,
    substitutions: state.substitutions,
    temporaryLessons: state.temporaryLessons,
    lessonStatuses: state.lessonStatuses,
    removedLessons: state.removedLessons,
    sickLeaves: state.sickLeaves,
    acknowledgedConflictKeys: state.acknowledgedConflictKeys,
  };
}
