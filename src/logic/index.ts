/**
 * Logic module - pure business logic functions
 * No React, no side effects, no DOM
 */

// ScheduledLesson factory
export { createScheduledLesson, copyScheduledLesson } from './createScheduledLesson';
export { findRequirementForScheduledLesson } from './lessonRequirementMatching';
export {
  getRequirementIdentityKey,
  getScheduledLessonIdentityKey,
  requirementMatchesScheduledLesson,
  requirementsHaveSameIdentity,
} from './lessonIdentity';
export {
  reduceEditorInteraction,
  reduceEditorDialog,
  getAssigningLesson,
  getAssigningRemovedLessonIds,
  getAssigningSubstitution,
  getCopiedLesson,
  getMovingLesson,
  getInteractionRequirement,
  createReplacementRoomDialog,
  createPendingPartnerMerge,
  canUseForcePlacement,
  canUseRegularPlacementTarget,
  supportsForcePlacement,
} from './editorFlow';
export type {
  CopiedLessonData,
  MovingLessonData,
  EditorInteraction,
  EditorInteractionEvent,
  RoomDialogData,
  ReplacementDialogData,
  PartnerMergeSource,
  PendingPartnerMerge,
  ChangeRoomDialogData,
  MoveRoomDialogData,
  EditorDialog,
  EditorDialogEvent,
} from './editorFlow';

// Schedule manipulation
export {
  getSlotLessons,
  isSlotOccupied,
  getLessonAt,
  createEmptySlot,
  createEmptyDaySchedule,
  createEmptyClassSchedule,
  createEmptySchedule,
  normalizeSchedule,
  addLessonToSlot,
  removeLessonFromSlot,
  updateLessonRoom,
  replaceLessonInSlot,
  cloneSchedule,
  schedulesEqual,
  isSlotDifferentFromTemplate,
  hasSlotRoomChange,
  isTeacherSlotChanged,
  computeChangedCells,
  computeTeacherChangedCells,
} from './schedule';

// Validation and conflict detection
export {
  isTeacherBanned,
  getTeacherConflict,
  isTeacherFree,
  canLessonsCoexist,
  canAssignLesson,
  getCellStatus,
  validateSchedule,
  findGaps,
  suggestGapExclusions,
} from './validation';
export type {
  AssignmentCheckResult,
  ScheduleConflict,
  ScheduleValidationOptions,
  ScheduleGap,
} from './validation';

// Counting and progress
export {
  getLessonKey,
  getScheduledCounts,
  getUnscheduledLessons,
  getTotalUnscheduledCount,
  isClassFullyScheduled,
  getClassProgress,
  getClassesWithRemaining,
  getLessonsPerDay,
  getTeacherLessonsPerDay,
  getTeachersOnDay,
  getTeacherLessonsOnDay,
  getRoomLessonsOnDay,
  mergeWithTemporaryLessons,
} from './counting';
export type { ClassProgress } from './counting';

export {
  findLessonListCleanupPlan,
  getLessonListCleanupSignature,
  LESSON_LIST_RECONCILIATION_ENABLED,
  shouldShowLessonListCleanupPrompt,
} from './lessonListCleanup';
export type {
  LessonListCleanupPlan,
  LessonListCleanupRemoval,
} from './lessonListCleanup';

// Schedule traversal
export { forEachSlot, forEachSlotAt } from './traversal';

// Unscheduled panel helpers
export { computeMergedTemps } from './mergeTemporaryLessons';

// Telegram image export
export {
  getChangedClassesData,
  getTeacherChangesOnDay,
  getTeacherImageData,
  getAbsentTeachersData,
  getReplacementEntries,
  isReplacementLesson,
  getChangedClassCellKeys,
  renderClassesImage,
  renderTeachersImage,
  renderAbsentImage,
  buildReplacementsImage,
  downloadCanvasAsPng,
  saveCanvasPngToFolder,
  savePngCanvases,
} from './export-image';
export type { ClassesImageData, TeacherImageData, TeacherChangeDetail, ReplacementEntry, PngSaveOutcome } from './export-image';

export { runIndependentSaveTasks } from './saveReliability';
export type { NamedSaveTask } from './saveReliability';

export {
  buildWeeklyLessonGroups,
  getClassesWithTemporaryRemovals,
  isAssignableRemovalReason,
} from './weeklyLessonGroups';
export type { WeeklyLessonGroupItem, WeeklyLessonGroups } from './weeklyLessonGroups';

export {
  completeLessonOccurrences,
  restoreCompletedOccurrences,
  reclassifySickDayOccurrences,
  getCompletedCounts,
  migrateLegacyLessonStatuses,
  getOffGridLessonKey,
  getRequirementClassName,
} from './weeklyLessonState';

// Availability
export {
  getOccupiedRooms,
  getAvailableRooms,
  isRoomAvailable,
  getAvailableLessonsForSlot,
  getSubstituteTeachers,
  getFreeTeachersAtSlot,
  getTeacherClassesAtTime,
} from './availability';
export type { AvailableLessonsResult } from './availability';

// Export grid map builders
export { buildTeacherScheduleMap, buildRoomScheduleMap } from './exportMaps';
export type { ScheduleEntry, ScheduleMap } from './exportMaps';

// Partner availability
export {
  generatePartnerAvailability,
  parsePartnerFile,
  computeMatchedTeachers,
  buildPartnerBusySet,
} from './partner';
