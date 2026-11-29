import type {
  CellStatusInfo,
  CellRef,
  Day,
  LessonNumber,
  LessonRequirement,
  ScheduledLesson,
  VersionType,
} from '@/types';

export function supportsForcePlacement(versionType: VersionType): boolean {
  return versionType === 'technical' || versionType === 'weekly' || versionType === 'template';
}

export function canUseRegularPlacementTarget(status: CellStatusInfo): boolean {
  return status.status === 'available';
}

export interface CopiedLessonData {
  requirement: LessonRequirement;
  lesson: ScheduledLesson;
  sourceRef: CellRef & { lessonIndex: number };
}

export interface MovingLessonData {
  sourceRef: CellRef & { lessonIndex: number };
  lesson: ScheduledLesson;
}

export interface SubstitutionDraft {
  originalTeacher: string;
  isUnionSubstitution?: boolean;
}

export type EditorInteraction =
  | { type: 'idle' }
  | { type: 'assigning'; lesson: LessonRequirement; removedLessonIds?: string[]; substitution?: SubstitutionDraft }
  | { type: 'copying'; lesson: CopiedLessonData }
  | { type: 'moving'; lesson: MovingLessonData };

export type EditorInteractionEvent =
  | { type: 'SELECT_LESSON'; lesson: LessonRequirement; removedLessonIds?: string[]; substitution?: SubstitutionDraft }
  | { type: 'START_COPY'; lesson: CopiedLessonData }
  | { type: 'START_MOVE'; lesson: MovingLessonData }
  | { type: 'CANCEL' };

export function canUseForcePlacement(
  versionType: VersionType,
  interaction: EditorInteraction
): boolean {
  return supportsForcePlacement(versionType)
    && (interaction.type === 'assigning' || interaction.type === 'moving');
}

export function reduceEditorInteraction(
  _state: EditorInteraction,
  event: EditorInteractionEvent
): EditorInteraction {
  switch (event.type) {
    case 'SELECT_LESSON':
      return {
        type: 'assigning',
        lesson: event.lesson,
        ...(event.removedLessonIds?.length ? { removedLessonIds: [...event.removedLessonIds] } : {}),
        ...(event.substitution ? { substitution: { ...event.substitution } } : {}),
      };
    case 'START_COPY':
      return { type: 'copying', lesson: event.lesson };
    case 'START_MOVE':
      return { type: 'moving', lesson: event.lesson };
    case 'CANCEL':
      return { type: 'idle' };
  }
}

export function getAssigningLesson(
  interaction: EditorInteraction
): LessonRequirement | null {
  return interaction.type === 'assigning' ? interaction.lesson : null;
}

export function getAssigningRemovedLessonIds(interaction: EditorInteraction): string[] {
  return interaction.type === 'assigning' ? interaction.removedLessonIds ?? [] : [];
}

export function getAssigningSubstitution(interaction: EditorInteraction): SubstitutionDraft | null {
  return interaction.type === 'assigning' ? interaction.substitution ?? null : null;
}

export function getCopiedLesson(
  interaction: EditorInteraction
): CopiedLessonData | null {
  return interaction.type === 'copying' ? interaction.lesson : null;
}

export function getMovingLesson(
  interaction: EditorInteraction
): MovingLessonData | null {
  return interaction.type === 'moving' ? interaction.lesson : null;
}

export function getInteractionRequirement(
  interaction: EditorInteraction
): LessonRequirement | null {
  switch (interaction.type) {
    case 'idle':
      return null;
    case 'assigning':
      return interaction.lesson;
    case 'copying':
      return interaction.lesson.requirement;
    case 'moving':
      return {
        id: interaction.lesson.lesson.requirementId,
        type: interaction.lesson.lesson.group ? 'group' : 'class',
        classOrGroup: interaction.lesson.lesson.group ?? interaction.lesson.sourceRef.className,
        className: interaction.lesson.sourceRef.className,
        subject: interaction.lesson.lesson.subject,
        teacher: interaction.lesson.lesson.teacher,
        teacher2: interaction.lesson.lesson.teacher2,
        countPerWeek: 1,
      };
  }
}

export interface RoomDialogData {
  day: Day;
  lessonNum: LessonNumber;
  bulkCells?: CellRef[];
  forceOverride?: boolean;
  fromReplacement?: boolean;
  replacementSource?: CellRef & { lessonIndex: number; expectedLessonId: string };
}

export interface ReplacementDialogData {
  day: Day;
  lessonNum: LessonNumber;
  lessonIndex: number | null;
  currentLesson?: {
    id: string;
    requirementId: string;
    subject: string;
    teacher: string;
    teacher2?: string;
    group?: string;
  };
}

export interface PartnerMergeSource {
  sourceDay: Day;
  sourceLessonNum: LessonNumber;
  partnerLessonIndex: number;
}

export interface PendingPartnerMerge extends PartnerMergeSource {
  requirement: LessonRequirement;
}

/** Snapshot source coordinates before the temporary-lesson modal closes. */
export function createPendingPartnerMerge(
  source: PartnerMergeSource,
  requirement: LessonRequirement,
): PendingPartnerMerge {
  return { ...source, requirement };
}

export function createReplacementRoomDialog(
  replacement: ReplacementDialogData,
  className: string
): RoomDialogData {
  return {
    day: replacement.day,
    lessonNum: replacement.lessonNum,
    fromReplacement: true,
    ...(replacement.lessonIndex === null || !replacement.currentLesson ? {} : {
      replacementSource: {
        className,
        day: replacement.day,
        lessonNum: replacement.lessonNum,
        lessonIndex: replacement.lessonIndex,
        expectedLessonId: replacement.currentLesson.id,
      },
    }),
  };
}

export interface ChangeRoomDialogData {
  day: Day;
  lessonNum: LessonNumber;
  lessonIndex: number;
  subject: string;
  teacher: string;
  isGroup: boolean;
}

export interface MoveRoomDialogData {
  day: Day;
  lessonNum: LessonNumber;
  forceOverride?: boolean;
}

export type EditorDialog =
  | { type: 'none' }
  | { type: 'room'; data: RoomDialogData }
  | { type: 'replacement'; data: ReplacementDialogData }
  | { type: 'changeRoom'; data: ChangeRoomDialogData }
  | { type: 'moveRoom'; data: MoveRoomDialogData };

export type EditorDialogEvent =
  | { type: 'OPEN_ROOM'; data: RoomDialogData }
  | { type: 'OPEN_REPLACEMENT'; data: ReplacementDialogData }
  | { type: 'OPEN_CHANGE_ROOM'; data: ChangeRoomDialogData }
  | { type: 'OPEN_MOVE_ROOM'; data: MoveRoomDialogData }
  | { type: 'CLOSE' };

export function reduceEditorDialog(
  _state: EditorDialog,
  event: EditorDialogEvent
): EditorDialog {
  switch (event.type) {
    case 'OPEN_ROOM':
      return { type: 'room', data: event.data };
    case 'OPEN_REPLACEMENT':
      return { type: 'replacement', data: event.data };
    case 'OPEN_CHANGE_ROOM':
      return { type: 'changeRoom', data: event.data };
    case 'OPEN_MOVE_ROOM':
      return { type: 'moveRoom', data: event.data };
    case 'CLOSE':
      return { type: 'none' };
  }
}
