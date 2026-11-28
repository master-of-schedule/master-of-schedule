import { createVersion, saveVersionSnapshot } from '@/db';
import { useScheduleStore } from '@/stores/scheduleStore';

/** One save path for Editor, Start and desktop close. */
export async function saveCurrentVersion(): Promise<{ savedCurrentRevision: boolean; id: string }> {
  const state = useScheduleStore.getState();
  const revision = state.revision;
  const sessionId = state.sessionId;
  const name = state.versionName || `Расписание ${new Date().toLocaleDateString('ru-RU')}`;
  const snapshot = {
    name,
    schedule: state.schedule,
    substitutions: state.substitutions,
    temporaryLessons: state.temporaryLessons,
    lessonStatuses: state.lessonStatuses,
    acknowledgedConflictKeys: state.acknowledgedConflictKeys,
    removedLessons: state.removedLessons,
    sickLeaves: state.sickLeaves,
  };

  const id = state.versionId ?? (await createVersion({
    ...snapshot,
    type: state.versionType,
    lessonListId: state.lessonListId,
    mondayDate: state.mondayDate ?? undefined,
    daysPerWeek: state.versionDaysPerWeek ?? undefined,
    baseTemplateId: state.baseTemplateId ?? undefined,
  })).id;
  if (state.versionId) await saveVersionSnapshot(id, snapshot);
  useScheduleStore.getState().markSaved(id, name, revision, sessionId);
  const current = useScheduleStore.getState();
  return { savedCurrentRevision: current.revision === revision && current.sessionId === sessionId, id };
}
