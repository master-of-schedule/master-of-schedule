/**
 * Schedule Store - Current schedule state with undo/redo history (Protocol)
 */

import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { useDataStore } from './dataStore';
import type {
  Schedule,
  ScheduledLesson,
  Substitution,
  VersionType,
  Day,
  LessonNumber,
  LessonRequirement,
  LessonStatus,
  HistoryEntry,
  HistoryActionType,
  RemovedLesson,
  RemovedLessonReason,
  RestorableLessonReason,
  SickLeave,
} from '@/types';
import { describeAction } from '@/types';
import { generateId } from '@/utils/generateId';
import { AUTUMN_LESSON_LIST_ID, requirementsForList } from '@/logic/lessonLists';
import { requirementsHaveSameIdentity } from '@/logic/lessonIdentity';
import {
  addLessonToSlot,
  removeLessonFromSlot,
  updateLessonRoom,
  cloneSchedule,
  completeLessonOccurrences,
  restoreCompletedOccurrences,
  reclassifySickDayOccurrences,
  migrateLegacyLessonStatuses,
  buildWeeklyLessonGroups,
  getUnscheduledLessons,
  getOffGridLessonKey,
  createScheduledLesson,
} from '@/logic';

interface ScheduleState {
  // Current schedule
  schedule: Schedule;

  // Version info
  versionId: string | null;
  versionType: VersionType;
  versionName: string;
  lessonListId: string;
  mondayDate: Date | null; // For weekly schedules
  versionDaysPerWeek: number | null; // Per-version day count override (weekly schedules)
  isDirty: boolean;
  /** JSON file has not been exported since the last schedule change */
  jsonIsDirty: boolean;
  /** Monotonic editor revision; async saves may only acknowledge the revision they captured. */
  revision: number;
  /** Changes only when the editor opens or creates another version. */
  sessionId: number;

  // Base template for diff highlighting (weekly schedules only)
  baseTemplateId: string | null;
  baseTemplateSchedule: Schedule | null;

  // History (Protocol)
  history: HistoryEntry[];
  historyIndex: number; // Current position in history (-1 = no history)

  // Substitutions
  substitutions: Substitution[];

  // Temporary extra lessons (per-version, not in master requirements)
  temporaryLessons: LessonRequirement[];

  // Legacy pre-3.10 statuses. Values are migrated to removedLessons on load.
  lessonStatuses: Record<string, LessonStatus>;

  // Weekly removal tracking (persisted per version)
  removedLessons: RemovedLesson[];
  sickLeaves: SickLeave[];

  /**
   * Acknowledged conflict keys for the current version.
   * Persisted to IndexedDB on save; restored on load.
   * Cleared for a slot when a lesson is assigned to or removed from that slot.
   * Does NOT clear on: undo/redo, room changes.
   */
  acknowledgedConflictKeys: string[];

  // Actions - Schedule modification
  assignLesson: (params: {
    className: string;
    day: Day;
    lessonNum: LessonNumber;
    lesson: ScheduledLesson;
    /** Consume this explicit panel entry when returning a removed lesson. */
    removedLessonIds?: string[];
  }) => void;

  removeLesson: (params: {
    className: string;
    day: Day;
    lessonNum: LessonNumber;
    lessonIndex: number;
  }) => string | null;

  removeLessonTemporarily: (params: {
    className: string;
    day: Day;
    lessonNum: LessonNumber;
    lessonIndex: number;
  }) => string | null;

  removeLessons: (params: {
    className: string;
    day: Day;
    lessonNum: LessonNumber;
    lessonIndex: number;
  }[]) => void;

  changeRoom: (params: {
    className: string;
    day: Day;
    lessonNum: LessonNumber;
    lessonIndex: number;
    newRoom: string;
  }) => void;

  replaceLesson: (params: {
    className: string;
    day: Day;
    lessonNum: LessonNumber;
    lessonIndex: number;
    newLesson: ScheduledLesson;
    expectedLessonId: string;
    removedLessonIds?: string[];
  }) => boolean;

  moveLesson: (params: {
    source: { className: string; day: Day; lessonNum: LessonNumber; lessonIndex: number; expectedLessonId: string };
    target: { className: string; day: Day; lessonNum: LessonNumber };
    room: string;
    forceOverride?: boolean;
  }) => boolean;

  // Actions - Substitution
  addSubstitution: (substitution: Substitution) => void;
  removeSubstitution: (id: string) => void;

  // Actions - Temporary lessons
  addTemporaryLesson: (lesson: LessonRequirement) => void;
  updateTemporaryLesson: (lesson: LessonRequirement) => void;
  removeTemporaryLesson: (id: string) => void;
  mergePartnerLesson: (params: {
    className: string; day: Day; lessonNum: LessonNumber; partnerLessonIndex: number;
    requirement: LessonRequirement; room: string;
  }) => void;

  // Actions - occurrence-level conducted state
  markLessonsCompleted: (params: {
    requirement: LessonRequirement;
    className: string;
    removalIds: string[];
    count: number;
    implicitReason: RestorableLessonReason;
  }) => void;
  clearCompletedLessons: (params: {
    requirement: LessonRequirement;
    className: string;
    removalIds: string[];
  }) => void;

  // Actions - Weekly illness markers
  setSickLeave: (teacher: string, day: Day, isSick: boolean) => void;

  // Actions - History
  undo: () => void;
  redo: () => void;
  undoAll: () => void;
  goToHistoryEntry: (index: number) => void;
  clearHistory: () => void;

  // Actions - Partner class schedule management (system ops — not added to undo history)
  /**
   * Remove all lessons for the given class names from the current schedule.
   * Used when loading a partner JSON so partnerBusySet becomes the sole source of partner occupancy.
   */
  clearPartnerClassLessons: (classNames: string[]) => void;
  /**
   * Merge a previously saved partner-class schedule slice back into the current schedule.
   * Used when the partner file is cleared/reverted.
   */
  restorePartnerClassLessons: (savedSchedule: Schedule) => void;

  // Actions - Conflict acknowledgement
  acknowledgeConflict: (key: string) => void;
  clearConflictAcks: (day: Day, lessonNum: LessonNumber) => void;

  // Actions - Version management
  newSchedule: (type: VersionType, mondayDate?: Date, baseTemplateId?: string, baseTemplateSchedule?: Schedule, daysPerWeek?: number, name?: string, lessonListId?: string) => void;
  loadSchedule: (params: {
    schedule: Schedule;
    versionId: string;
    versionType: VersionType;
    versionName: string;
    lessonListId?: string;
    mondayDate?: Date;
    versionDaysPerWeek?: number;
    substitutions?: Substitution[];
    temporaryLessons?: LessonRequirement[];
    lessonStatuses?: Record<string, LessonStatus>;
    removedLessons?: RemovedLesson[];
    sickLeaves?: SickLeave[];
    acknowledgedConflictKeys?: string[];
    baseTemplateId?: string;
    baseTemplateSchedule?: Schedule;
  }) => void;
  markSaved: (versionId: string, versionName: string, revision?: number, sessionId?: number) => void;
  markJsonSaved: (revision?: number) => void;
  markBackupDirty: () => void;
  updateVersionName: (name: string) => void;

  // Helpers
  getHistoryDescription: (index: number) => string;
}


/** Returns history up to and including the current index, discarding any redo entries. */
function truncateHistory(history: HistoryEntry[], historyIndex: number): HistoryEntry[] {
  return historyIndex < history.length - 1
    ? history.slice(0, historyIndex + 1)
    : [...history];
}

function createHistoryEntry(
  actionType: HistoryActionType,
  description: string,
  schedule: Schedule,
  substitutions: Substitution[],
  removedLessons: RemovedLesson[] = [],
  sickLeaves: SickLeave[] = [],
  temporaryLessons: LessonRequirement[] = [],
): HistoryEntry {
  return {
    id: generateId(),
    timestamp: new Date(),
    actionType,
    description,
    schedule: cloneSchedule(schedule),
    substitutions: substitutions.map(s => ({ ...s })),
    removedLessons: removedLessons.map(item => ({
      ...item,
      requirement: { ...item.requirement },
      lesson: { ...item.lesson },
    })),
    sickLeaves: sickLeaves.map(item => ({ ...item })),
    temporaryLessons: temporaryLessons.map(item => ({ ...item })),
  };
}

function historyState(entry: HistoryEntry) {
  return {
    schedule: cloneSchedule(entry.schedule),
    substitutions: entry.substitutions.map(item => ({ ...item })),
    removedLessons: entry.removedLessons?.map(item => ({ ...item, requirement: { ...item.requirement }, lesson: { ...item.lesson } })) ?? [],
    sickLeaves: entry.sickLeaves?.map(item => ({ ...item })) ?? [],
    temporaryLessons: entry.temporaryLessons?.map(item => ({ ...item })) ?? [],
  };
}

function resolveRemovalRequirement(requirements: LessonRequirement[], snapshot: LessonRequirement): LessonRequirement {
  const exact = requirements.find(item => item.id === snapshot.id);
  if (exact) return exact;

  const matching = requirements.filter(item => requirementsHaveSameIdentity(item, snapshot));
  return matching.length === 1 ? matching[0] : snapshot;
}

function isLessonTeacher(lesson: ScheduledLesson, teacher: string): boolean {
  return lesson.teacher === teacher || lesson.teacher2 === teacher;
}

function makeRemovedLesson(
  state: Pick<ScheduleState, 'lessonListId' | 'temporaryLessons'>,
  params: { className: string; day: Day; lessonNum: LessonNumber },
  lesson: ScheduledLesson,
  reason: RemovedLessonReason,
): RemovedLesson {
  const requirements = requirementsForList(useDataStore.getState().lessonRequirements, state.lessonListId);
  const requirement = resolveRemovalRequirement([...requirements, ...state.temporaryLessons], {
    id: lesson.requirementId,
    type: lesson.group ? 'group' : 'class',
    classOrGroup: lesson.group ?? params.className,
    className: lesson.group ? params.className : undefined,
    subject: lesson.subject,
    teacher: lesson.teacher,
    teacher2: lesson.teacher2,
    countPerWeek: 1,
  });
  const isTemporary = state.temporaryLessons.some(item => item.id === requirement.id);
  return {
    id: generateId(),
    reason: reason === 'withdrawn' && isTemporary ? 'temporary' : reason,
    className: params.className,
    day: params.day,
    lessonNum: params.lessonNum,
    requirement: { ...requirement },
    lesson: { ...lesson, requirementId: requirement.id },
  };
}

function getAutomaticRemovalReason(
  state: Pick<ScheduleState, 'versionType' | 'sickLeaves' | 'temporaryLessons'>,
  lesson: ScheduledLesson,
  day: Day,
): RemovedLessonReason {
  if (
    state.versionType === 'weekly' &&
    state.sickLeaves.some(mark => mark.day === day && isLessonTeacher(lesson, mark.teacher))
  ) {
    return 'sick';
  }
  if (state.temporaryLessons.some(item => item.id === lesson.requirementId)) {
    return 'temporary';
  }
  return 'withdrawn';
}

export const useScheduleStore = create<ScheduleState>()(
  immer((set, get) => ({
    // Initial state
    schedule: {},
    versionId: null,
    versionType: 'technical',
    versionName: 'Новое расписание',
    lessonListId: AUTUMN_LESSON_LIST_ID,
    mondayDate: null,
    versionDaysPerWeek: null,
    isDirty: false,
    jsonIsDirty: false,
    revision: 0,
    sessionId: 0,
    history: [],
    historyIndex: -1,
    substitutions: [],
    temporaryLessons: [],
    lessonStatuses: {},
    removedLessons: [],
    sickLeaves: [],
    acknowledgedConflictKeys: [],
    baseTemplateId: null,
    baseTemplateSchedule: null,

    // Assign a lesson to a slot
    assignLesson: ({ className, day, lessonNum, lesson, removedLessonIds }) => {
      if (useDataStore.getState().isReadOnlyYear) return;
      const state = get();

      // If we're not at the end of history, truncate future entries
      const newHistory = truncateHistory(state.history, state.historyIndex);

      const newSchedule = addLessonToSlot(state.schedule, className, day, lessonNum, lesson);
      const consumedRemovalId = removedLessonIds?.find(id =>
        state.removedLessons.some(item => item.id === id && item.reason !== 'completed' && item.reason !== 'sick')
      );
      if (removedLessonIds && removedLessonIds.length > 0 && !consumedRemovalId) return;
      const newRemovedLessons = consumedRemovalId
        ? state.removedLessons.filter(item => item.id !== consumedRemovalId)
        : state.removedLessons;

      const description = describeAction('assign', {
        subject: lesson.subject,
        className,
        day,
        lessonNum,
      });

      newHistory.push(createHistoryEntry(
        'assign', description, newSchedule, state.substitutions, newRemovedLessons, state.sickLeaves, state.temporaryLessons
      ));

      set({
        schedule: newSchedule,
        history: newHistory,
        historyIndex: newHistory.length - 1,
        removedLessons: newRemovedLessons,
        isDirty: true,
        jsonIsDirty: true,
        revision: get().revision + 1,
      });
    },

    // Remove a lesson from a slot
    removeLesson: ({ className, day, lessonNum, lessonIndex }) => {
      if (useDataStore.getState().isReadOnlyYear) return null;
      const state = get();
      const lessons = state.schedule[className]?.[day]?.[lessonNum]?.lessons ?? [];
      const lesson = lessons[lessonIndex];

      if (!lesson) return null;

      const newHistory = truncateHistory(state.history, state.historyIndex);

      const newSchedule = removeLessonFromSlot(state.schedule, className, day, lessonNum, lessonIndex);
      const removed = state.versionType === 'weekly'
        ? makeRemovedLesson(
          state,
          { className, day, lessonNum },
          lesson,
          getAutomaticRemovalReason(state, lesson, day),
        )
        : null;
      const newRemovedLessons = removed ? [...state.removedLessons, removed] : state.removedLessons;

      const description = describeAction('remove', {
        subject: lesson.subject,
        className,
        day,
        lessonNum,
      });

      newHistory.push(createHistoryEntry(
        'remove', description, newSchedule, state.substitutions, newRemovedLessons, state.sickLeaves, state.temporaryLessons
      ));

      set({
        schedule: newSchedule,
        history: newHistory,
        historyIndex: newHistory.length - 1,
        removedLessons: newRemovedLessons,
        isDirty: true,
        jsonIsDirty: true,
        revision: get().revision + 1,
      });
      return removed?.id ?? null;
    },

    removeLessonTemporarily: ({ className, day, lessonNum, lessonIndex }) => {
      if (useDataStore.getState().isReadOnlyYear) return null;
      const state = get();
      if (state.versionType !== 'weekly') return null;
      const lesson = state.schedule[className]?.[day]?.[lessonNum]?.lessons?.[lessonIndex];
      if (!lesson) return null;

      const newSchedule = removeLessonFromSlot(state.schedule, className, day, lessonNum, lessonIndex);
      const removed = makeRemovedLesson(state, { className, day, lessonNum }, lesson, 'temporary');
      const newRemovedLessons = [...state.removedLessons, removed];
      const newHistory = truncateHistory(state.history, state.historyIndex);
      const description = describeAction('temporary_remove', { subject: lesson.subject, className, day, lessonNum });
      newHistory.push(createHistoryEntry(
        'temporary_remove', description, newSchedule, state.substitutions, newRemovedLessons, state.sickLeaves, state.temporaryLessons
      ));

      set({
        schedule: newSchedule,
        removedLessons: newRemovedLessons,
        history: newHistory,
        historyIndex: newHistory.length - 1,
        isDirty: true,
        jsonIsDirty: true,
        revision: get().revision + 1,
      });
      return removed.id;
    },

    // Remove multiple lessons at once
    removeLessons: (items) => {
      if (useDataStore.getState().isReadOnlyYear) return;
      if (items.length === 0) return;

      const state = get();
      let newSchedule = state.schedule;
      const additions: RemovedLesson[] = [];

      // Sort by lessonIndex descending to avoid index shifting issues
      const sortedItems = [...items].sort((a, b) => b.lessonIndex - a.lessonIndex);

      for (const { className, day, lessonNum, lessonIndex } of sortedItems) {
        const lesson = newSchedule[className]?.[day]?.[lessonNum]?.lessons?.[lessonIndex];
        if (lesson && state.versionType === 'weekly') {
          additions.push(makeRemovedLesson(
            state,
            { className, day, lessonNum },
            lesson,
            getAutomaticRemovalReason(state, lesson, day),
          ));
        }
        newSchedule = removeLessonFromSlot(newSchedule, className, day, lessonNum, lessonIndex);
      }
      const newRemovedLessons = additions.length > 0
        ? [...state.removedLessons, ...additions]
        : state.removedLessons;

      const newHistory = truncateHistory(state.history, state.historyIndex);

      const uniqueClasses = [...new Set(items.map(i => i.className))].sort();
      const description = describeAction('multi_remove', {
        count: items.length,
        className: uniqueClasses.join(', '),
      });

      newHistory.push(createHistoryEntry(
        'multi_remove', description, newSchedule, state.substitutions, newRemovedLessons, state.sickLeaves, state.temporaryLessons
      ));

      set({
        schedule: newSchedule,
        history: newHistory,
        historyIndex: newHistory.length - 1,
        removedLessons: newRemovedLessons,
        isDirty: true,
        jsonIsDirty: true,
        revision: get().revision + 1,
      });
    },

    // Partner class schedule management — system ops, no undo history
    clearPartnerClassLessons: (classNames) => {
      if (classNames.length === 0) return;
      const state = get();
      const newSchedule = cloneSchedule(state.schedule);
      for (const name of classNames) {
        delete newSchedule[name];
      }
      set({ schedule: newSchedule, isDirty: true, jsonIsDirty: true, revision: get().revision + 1 });
    },

    restorePartnerClassLessons: (savedSchedule) => {
      const entries = Object.entries(savedSchedule);
      if (entries.length === 0) return;
      const state = get();
      const newSchedule = cloneSchedule(state.schedule);
      for (const [name, classSchedule] of entries) {
        newSchedule[name] = classSchedule;
      }
      set({ schedule: newSchedule, isDirty: true, jsonIsDirty: true, revision: get().revision + 1 });
    },

    // Change room for a lesson
    changeRoom: ({ className, day, lessonNum, lessonIndex, newRoom }) => {
      if (useDataStore.getState().isReadOnlyYear) return;
      const state = get();
      const lessons = state.schedule[className]?.[day]?.[lessonNum]?.lessons ?? [];
      const lesson = lessons[lessonIndex];

      if (!lesson) return;

      const newHistory = truncateHistory(state.history, state.historyIndex);

      const newSchedule = updateLessonRoom(state.schedule, className, day, lessonNum, lessonIndex, newRoom);

      const description = describeAction('change_room', {
        subject: lesson.subject,
        className,
        room: newRoom,
      });

      newHistory.push(createHistoryEntry(
        'change_room', description, newSchedule, state.substitutions, state.removedLessons, state.sickLeaves, state.temporaryLessons
      ));

      set({
        schedule: newSchedule,
        history: newHistory,
        historyIndex: newHistory.length - 1,
        isDirty: true,
        jsonIsDirty: true,
        revision: get().revision + 1,
      });
    },

    // Replace a lesson with another
    replaceLesson: ({ className, day, lessonNum, lessonIndex, newLesson, expectedLessonId, removedLessonIds }) => {
      if (useDataStore.getState().isReadOnlyYear) return false;
      const state = get();
      const oldLesson = state.schedule[className]?.[day]?.[lessonNum]?.lessons?.[lessonIndex];
      if (!oldLesson || oldLesson.id !== expectedLessonId) return false;
      const consumedRemovalId = removedLessonIds?.find(id =>
        state.removedLessons.some(item => item.id === id && item.reason !== 'completed' && item.reason !== 'sick')
      );
      if (removedLessonIds?.length && !consumedRemovalId) return false;

      // Remove old and add new
      let newSchedule = removeLessonFromSlot(state.schedule, className, day, lessonNum, lessonIndex);
      newSchedule = addLessonToSlot(newSchedule, className, day, lessonNum, newLesson);
      const removed = state.versionType === 'weekly' && oldLesson
        ? makeRemovedLesson(
          state,
          { className, day, lessonNum },
          oldLesson,
          getAutomaticRemovalReason(state, oldLesson, day),
        )
        : null;
      const newRemovedLessons = [
        ...state.removedLessons.filter(item => item.id !== consumedRemovalId),
        ...(removed ? [removed] : []),
      ];

      const newHistory = truncateHistory(state.history, state.historyIndex);

      const description = describeAction('substitute', {
        teacher: newLesson.teacher,
        className,
        day,
        lessonNum,
      });

      newHistory.push(createHistoryEntry(
        'substitute', description, newSchedule, state.substitutions, newRemovedLessons, state.sickLeaves, state.temporaryLessons
      ));

      set({
        schedule: newSchedule,
        history: newHistory,
        historyIndex: newHistory.length - 1,
        removedLessons: newRemovedLessons,
        isDirty: true,
        jsonIsDirty: true,
        revision: get().revision + 1,
      });
      return true;
    },

    moveLesson: ({ source, target, room, forceOverride }) => {
      if (useDataStore.getState().isReadOnlyYear) return false;
      const state = get();
      const oldLesson = state.schedule[source.className]?.[source.day]?.[source.lessonNum]?.lessons?.[source.lessonIndex];
      if (!oldLesson || oldLesson.id !== source.expectedLessonId) return false;
      let newSchedule = removeLessonFromSlot(state.schedule, source.className, source.day, source.lessonNum, source.lessonIndex);
      newSchedule = addLessonToSlot(newSchedule, target.className, target.day, target.lessonNum, {
        ...oldLesson,
        room,
        forceOverride: oldLesson.forceOverride || forceOverride ? true : undefined,
      });
      const history = truncateHistory(state.history, state.historyIndex);
      history.push(createHistoryEntry('move', describeAction('move', {
        subject: oldLesson.subject, className: target.className, day: target.day, lessonNum: target.lessonNum,
      }), newSchedule, state.substitutions, state.removedLessons, state.sickLeaves, state.temporaryLessons));
      set({ schedule: newSchedule, history, historyIndex: history.length - 1,
        isDirty: true, jsonIsDirty: true, revision: get().revision + 1 });
      return true;
    },

    // Add substitution record
    addSubstitution: (substitution) => {
      if (useDataStore.getState().isReadOnlyYear) return;
      set((state) => {
        state.substitutions.push(substitution);
        state.isDirty = true;
        state.jsonIsDirty = true;
        state.revision += 1;
      });
    },

    // Remove substitution record
    removeSubstitution: (id) => {
      if (useDataStore.getState().isReadOnlyYear) return;
      set((state) => {
        const index = state.substitutions.findIndex(s => s.id === id);
        if (index !== -1) {
          state.substitutions.splice(index, 1);
          state.isDirty = true;
          state.jsonIsDirty = true;
          state.revision += 1;
        }
      });
    },

    // Add a temporary lesson (per-version extra)
    addTemporaryLesson: (lesson) => {
      if (useDataStore.getState().isReadOnlyYear) return;
      const state = get();
      const temporaryLessons = [...state.temporaryLessons, { ...lesson }];
      const history = truncateHistory(state.history, state.historyIndex);
      history.push(createHistoryEntry('temporary_add', describeAction('temporary_add', {
        subject: lesson.subject, className: lesson.className ?? lesson.classOrGroup,
      }), state.schedule, state.substitutions, state.removedLessons, state.sickLeaves, temporaryLessons));
      set({ temporaryLessons, history, historyIndex: history.length - 1, isDirty: true, jsonIsDirty: true, revision: get().revision + 1 });
    },

    updateTemporaryLesson: (lesson) => {
      if (useDataStore.getState().isReadOnlyYear) return;
      const state = get();
      if (!state.temporaryLessons.some(item => item.id === lesson.id)) return;
      const temporaryLessons = state.temporaryLessons.map(item => item.id === lesson.id ? { ...lesson } : item);
      const updateScheduled = (schedule: Schedule): Schedule => {
        const copy = cloneSchedule(schedule);
        for (const classSchedule of Object.values(copy)) for (const daySchedule of Object.values(classSchedule)) {
          for (const slot of Object.values(daySchedule ?? {})) for (const placed of slot?.lessons ?? []) {
            if (placed.requirementId === lesson.id) Object.assign(placed, {
              subject: lesson.subject, teacher: lesson.teacher, teacher2: lesson.teacher2,
              group: lesson.type === 'group' ? lesson.classOrGroup : undefined,
            });
          }
        }
        return copy;
      };
      const schedule = updateScheduled(state.schedule);
      const removedLessons = state.removedLessons.map(item =>
        item.requirement.id === lesson.id || item.lesson.requirementId === lesson.id
          ? { ...item, requirement: { ...lesson }, lesson: { ...item.lesson, subject: lesson.subject, teacher: lesson.teacher, teacher2: lesson.teacher2, group: lesson.type === 'group' ? lesson.classOrGroup : undefined } }
          : item
      );
      const history = truncateHistory(state.history, state.historyIndex);
      history.push(createHistoryEntry('temporary_edit', describeAction('temporary_edit', {
        subject: lesson.subject, className: lesson.className ?? lesson.classOrGroup,
      }), schedule, state.substitutions, removedLessons, state.sickLeaves, temporaryLessons));
      set({ schedule, removedLessons, temporaryLessons, history, historyIndex: history.length - 1, isDirty: true, jsonIsDirty: true, revision: get().revision + 1 });
    },

    // Remove a temporary lesson
    removeTemporaryLesson: (id) => {
      if (useDataStore.getState().isReadOnlyYear) return;
      const state = get();
      const lesson = state.temporaryLessons.find(item => item.id === id);
      if (!lesson) return;
      const temporaryLessons = state.temporaryLessons.filter(item => item.id !== id);
      const removedLessons = state.removedLessons.filter(item => item.requirement.id !== id && item.lesson.requirementId !== id);
      const history = truncateHistory(state.history, state.historyIndex);
      history.push(createHistoryEntry('temporary_delete', describeAction('temporary_delete', {
        subject: lesson.subject, className: lesson.className ?? lesson.classOrGroup,
      }), state.schedule, state.substitutions, removedLessons, state.sickLeaves, temporaryLessons));
      set({ temporaryLessons, removedLessons, history, historyIndex: history.length - 1, isDirty: true, jsonIsDirty: true, revision: get().revision + 1 });
    },

    mergePartnerLesson: ({ className, day, lessonNum, partnerLessonIndex, requirement, room }) => {
      if (useDataStore.getState().isReadOnlyYear) return;
      const state = get();
      const originals = state.schedule[className]?.[day]?.[lessonNum]?.lessons ?? [];
      if (!originals[partnerLessonIndex]) return;
      const schedule = cloneSchedule(state.schedule);
      schedule[className][day]![lessonNum] = {
        lessons: [createScheduledLesson(requirement, room)],
      };
      const additions = originals.map((original, index) => {
        const reason = getAutomaticRemovalReason(state, original, day);
        const removed = makeRemovedLesson(state, { className, day, lessonNum }, original, reason);
        return index === partnerLessonIndex
          ? { ...removed, reason: 'completed' as const, previousReason: reason as RestorableLessonReason }
          : removed;
      });
      const removedLessons = [...state.removedLessons, ...additions];
      const temporaryLessons = [...state.temporaryLessons, { ...requirement }];
      const history = truncateHistory(state.history, state.historyIndex);
      history.push(createHistoryEntry('partner_merge', describeAction('partner_merge', {
        subject: requirement.subject, className,
      }), schedule, state.substitutions, removedLessons, state.sickLeaves, temporaryLessons));
      set({ schedule, removedLessons, temporaryLessons, history, historyIndex: history.length - 1, isDirty: true, jsonIsDirty: true, revision: get().revision + 1 });
    },

    markLessonsCompleted: ({ requirement, className, removalIds, count, implicitReason }) => {
      if (useDataStore.getState().isReadOnlyYear) return;
      const state = get();
      if (state.versionType !== 'weekly' || count <= 0) return;

      const unscheduled = getUnscheduledLessons([requirement], state.schedule, className);
      const groups = buildWeeklyLessonGroups(
        unscheduled,
        state.removedLessons,
        className,
        state.temporaryLessons,
      );
      const source = implicitReason === 'temporary' ? groups.temporary : groups.withdrawn;
      const targetKey = getOffGridLessonKey(requirement, className);
      const available = source.find(item =>
        getOffGridLessonKey(item.requirement, className) === targetKey
      )?.remaining ?? 0;
      const transitionCount = Math.min(count, available);
      if (transitionCount <= 0) return;

      const newRemovedLessons = completeLessonOccurrences(
        state.removedLessons,
        { requirement, className, removalIds, count: transitionCount, implicitReason },
        generateId,
      );
      const newHistory = truncateHistory(state.history, state.historyIndex);
      newHistory.push(createHistoryEntry(
        'complete',
        describeAction('complete', { subject: requirement.subject, className, count: transitionCount }),
        state.schedule,
        state.substitutions,
        newRemovedLessons,
        state.sickLeaves,
        state.temporaryLessons,
      ));
      set({
        removedLessons: newRemovedLessons,
        history: newHistory,
        historyIndex: newHistory.length - 1,
        isDirty: true,
        jsonIsDirty: true,
        revision: get().revision + 1,
      });
    },

    clearCompletedLessons: ({ requirement, className, removalIds }) => {
      if (useDataStore.getState().isReadOnlyYear || removalIds.length === 0) return;
      const state = get();
      if (state.versionType !== 'weekly') return;

      const newRemovedLessons = restoreCompletedOccurrences(state.removedLessons, removalIds);
      const newHistory = truncateHistory(state.history, state.historyIndex);
      newHistory.push(createHistoryEntry(
        'clear_complete',
        describeAction('clear_complete', { subject: requirement.subject, className }),
        state.schedule,
        state.substitutions,
        newRemovedLessons,
        state.sickLeaves,
        state.temporaryLessons,
      ));
      set({
        removedLessons: newRemovedLessons,
        history: newHistory,
        historyIndex: newHistory.length - 1,
        isDirty: true,
        jsonIsDirty: true,
        revision: get().revision + 1,
      });
    },

    setSickLeave: (teacher, day, isSick) => {
      if (useDataStore.getState().isReadOnlyYear) return;
      const state = get();
      if (state.versionType !== 'weekly') return;

      const alreadyMarked = state.sickLeaves.some(item => item.teacher === teacher && item.day === day);
      if (alreadyMarked === isSick) return;

      const newSickLeaves = isSick
        ? [...state.sickLeaves, { teacher, day }]
        : state.sickLeaves.filter(item => !(item.teacher === teacher && item.day === day));
      const newRemovedLessons = reclassifySickDayOccurrences(state.removedLessons, teacher, day, isSick);
      const newHistory = truncateHistory(state.history, state.historyIndex);
      const description = describeAction('sick_leave', { teacher, day });
      newHistory.push(createHistoryEntry(
        'sick_leave', description, state.schedule, state.substitutions, newRemovedLessons, newSickLeaves, state.temporaryLessons
      ));

      set({
        sickLeaves: newSickLeaves,
        removedLessons: newRemovedLessons,
        history: newHistory,
        historyIndex: newHistory.length - 1,
        isDirty: true,
        jsonIsDirty: true,
        revision: get().revision + 1,
      });
    },

    // Undo - go back one step in history
    undo: () => {
      if (useDataStore.getState().isReadOnlyYear) return;
      const state = get();
      if (state.historyIndex <= 0) return;

      const newIndex = state.historyIndex - 1;
      const entry = state.history[newIndex];

      set({
        ...historyState(entry),
        historyIndex: newIndex,
        isDirty: true,
        jsonIsDirty: true,
        revision: get().revision + 1,
      });
    },

    // Redo - go forward one step in history
    redo: () => {
      if (useDataStore.getState().isReadOnlyYear) return;
      const state = get();
      if (state.historyIndex >= state.history.length - 1) return;

      const newIndex = state.historyIndex + 1;
      const entry = state.history[newIndex];

      set({
        ...historyState(entry),
        historyIndex: newIndex,
        isDirty: true,
        jsonIsDirty: true,
        revision: get().revision + 1,
      });
    },

    // Undo all - go back to the beginning
    undoAll: () => {
      if (useDataStore.getState().isReadOnlyYear) return;
      const state = get();
      if (state.historyIndex <= 0 || state.history.length === 0) return;

      const entry = state.history[0];

      set({
        ...historyState(entry),
        historyIndex: 0,
        isDirty: true,
        jsonIsDirty: true,
        revision: get().revision + 1,
      });
    },

    // Jump to specific history entry
    goToHistoryEntry: (index) => {
      if (useDataStore.getState().isReadOnlyYear) return;
      const state = get();
      if (index < 0 || index >= state.history.length) return;

      const entry = state.history[index];

      set({
        ...historyState(entry),
        historyIndex: index,
        isDirty: true,
        jsonIsDirty: true,
        revision: get().revision + 1,
      });
    },

    // Clear history (after save)
    clearHistory: () => {
      const state = get();

      // Keep only current state as initial entry
      const currentEntry = createHistoryEntry(
        'import',
        'Сохранено',
        state.schedule,
        state.substitutions,
        state.removedLessons,
        state.sickLeaves,
        state.temporaryLessons,
      );

      set({
        history: [currentEntry],
        historyIndex: 0,
      });
    },

    // Conflict acknowledgement
    acknowledgeConflict: (key) => set((state) => ({
      acknowledgedConflictKeys: state.acknowledgedConflictKeys.includes(key)
        ? state.acknowledgedConflictKeys
        : [...state.acknowledgedConflictKeys, key],
      isDirty: true,
      jsonIsDirty: true,
        revision: get().revision + 1,
    })),
    clearConflictAcks: (day, lessonNum) => set((state) => ({
      acknowledgedConflictKeys: state.acknowledgedConflictKeys.filter(
        k => !k.includes(`|${day}|${lessonNum}|`)
      ),
    })),

    // Create new empty schedule
    newSchedule: (type, mondayDate, baseTemplateId, baseTemplateSchedule, daysPerWeek, name, lessonListId) => {
      if (useDataStore.getState().isReadOnlyYear) return;
      const initialEntry = createHistoryEntry('import', 'Начало', {}, [], [], [], []);
      set({
        schedule: {},
        versionId: null,
        versionType: type,
        versionName: name?.trim() || 'Новое расписание',
        lessonListId: lessonListId ?? useDataStore.getState().selectedLessonListId,
        mondayDate: mondayDate ?? null,
        versionDaysPerWeek: daysPerWeek ?? null,
        isDirty: false,
        jsonIsDirty: get().jsonIsDirty,
        revision: get().revision + 1,
        sessionId: get().sessionId + 1,
        history: [initialEntry],
        historyIndex: 0,
        substitutions: [],
        temporaryLessons: [],
        lessonStatuses: {},
        removedLessons: [],
        sickLeaves: [],
        acknowledgedConflictKeys: [],
        baseTemplateId: baseTemplateId ?? null,
        baseTemplateSchedule: baseTemplateSchedule ? cloneSchedule(baseTemplateSchedule) : null,
      });
    },

    // Load existing schedule
    loadSchedule: ({ schedule, versionId, versionType, versionName, lessonListId, mondayDate, versionDaysPerWeek, substitutions, temporaryLessons, lessonStatuses, removedLessons, sickLeaves, acknowledgedConflictKeys, baseTemplateId, baseTemplateSchedule }) => {
      const requirements = requirementsForList(useDataStore.getState().lessonRequirements, lessonListId);
      const activeRequirements = [...requirements, ...(temporaryLessons ?? [])];
      const linkedRemovals = (removedLessons ?? []).map(item => {
        const requirement = resolveRemovalRequirement(activeRequirements, item.requirement);
        if (requirement.id === item.requirement.id) return item;
        return { ...item, requirement: { ...requirement }, lesson: { ...item.lesson, requirementId: requirement.id } };
      });
      const migratedRemovedLessons = migrateLegacyLessonStatuses(
        requirements,
        temporaryLessons ?? [],
        linkedRemovals,
        lessonStatuses,
        generateId,
      );
      const initialEntry = createHistoryEntry(
        'import',
        'Загружено',
        schedule,
        substitutions ?? [],
        migratedRemovedLessons,
        sickLeaves ?? [],
        temporaryLessons ?? [],
      );

      set({
        schedule: cloneSchedule(schedule),
        versionId,
        versionType,
        versionName,
        lessonListId: lessonListId ?? AUTUMN_LESSON_LIST_ID,
        mondayDate: mondayDate ?? null,
        versionDaysPerWeek: versionDaysPerWeek ?? null,
        isDirty: false,
        jsonIsDirty: get().jsonIsDirty,
        revision: get().revision + 1,
        sessionId: get().sessionId + 1,
        history: [initialEntry],
        historyIndex: 0,
        substitutions: substitutions ?? [],
        temporaryLessons: temporaryLessons ?? [],
        lessonStatuses: {},
        removedLessons: migratedRemovedLessons,
        sickLeaves: sickLeaves ?? [],
        acknowledgedConflictKeys: acknowledgedConflictKeys ?? [],
        baseTemplateId: baseTemplateId ?? null,
        baseTemplateSchedule: baseTemplateSchedule ? cloneSchedule(baseTemplateSchedule) : null,
      });
    },

    // Mark as saved
    markSaved: (versionId, versionName, revision = get().revision, sessionId = get().sessionId) => {
      set((state) => ({
        versionId: state.sessionId === sessionId ? state.versionId ?? versionId : state.versionId,
        versionName: state.sessionId === sessionId && state.revision === revision ? versionName : state.versionName,
        isDirty: state.sessionId === sessionId && state.revision === revision ? false : state.isDirty,
      }));
    },

    // Mark JSON file as saved (exported)
    markJsonSaved: (revision = get().revision) => {
      set((state) => ({ jsonIsDirty: state.revision === revision ? false : state.jsonIsDirty }));
    },

    markBackupDirty: () => set({ jsonIsDirty: true, revision: get().revision + 1 }),

    // Update version name
    updateVersionName: (name) => {
      if (useDataStore.getState().isReadOnlyYear) return;
      set({
        versionName: name,
        isDirty: true,
        jsonIsDirty: true,
        revision: get().revision + 1,
      });
    },

    // Get description for history entry
    getHistoryDescription: (index) => {
      const state = get();
      return state.history[index]?.description ?? '';
    },
  }))
);

// Selectors
export const useCanUndo = () =>
  useScheduleStore((state) => state.historyIndex > 0);

export const useCanRedo = () =>
  useScheduleStore((state) => state.historyIndex < state.history.length - 1);

export const useIsDirty = () =>
  useScheduleStore((state) => state.isDirty);

export const useScheduleSlot = (className: string, day: Day, lessonNum: LessonNumber) =>
  useScheduleStore((state) =>
    state.schedule[className]?.[day]?.[lessonNum]?.lessons ?? []
  );
