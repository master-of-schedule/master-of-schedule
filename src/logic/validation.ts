/**
 * Validation and conflict detection
 * Pure functions for checking schedule constraints
 */

import type {
  Schedule,
  ScheduledLesson,
  LessonRequirement,
  Teacher,
  Room,
  SchoolClass,
  Group,
  Day,
  LessonNumber,
  CellStatusInfo,
} from '@/types';
import { DAYS, LESSON_NUMBERS } from '@/types';
import { forEachSlotAt } from './traversal';
import { getSlotLessons } from './schedule';
import { classRoomStudentCount } from './roomPickerStudentCount';

/**
 * Result of checking if a lesson can be assigned
 */
export type AssignmentCheckResult =
  | { allowed: true }
  | { allowed: false; reason: 'teacher_banned' }
  | { allowed: false; reason: 'class_occupied' }
  | { allowed: false; reason: 'teacher_busy'; conflictClass: string; conflictSubject: string };

/**
 * Check if a teacher is banned at a specific time
 */
export function isTeacherBanned(
  teachers: Record<string, Teacher>,
  teacherName: string,
  day: Day,
  lessonNum: LessonNumber
): boolean {
  const teacher = teachers[teacherName];
  return teacher?.bans?.[day]?.includes(lessonNum) ?? false;
}

/**
 * Check if a teacher is busy in another class at a specific time
 * Returns the conflict info if busy, null if free
 */
export function getTeacherConflict(
  schedule: Schedule,
  teacherName: string,
  day: Day,
  lessonNum: LessonNumber,
  excludeClass?: string
): { className: string; subject: string } | null {
  for (const className of Object.keys(schedule)) {
    if (className === excludeClass) continue;

    const lessons = getSlotLessons(schedule, className, day, lessonNum);
    for (const lesson of lessons) {
      if (lesson.teacher === teacherName || lesson.teacher2 === teacherName) {
        return { className, subject: lesson.subject };
      }
    }
  }

  return null;
}

/**
 * Check if a teacher is free at a specific time
 */
export function isTeacherFree(
  schedule: Schedule,
  teachers: Record<string, Teacher>,
  teacherName: string,
  day: Day,
  lessonNum: LessonNumber,
  excludeClass?: string
): boolean {
  // Check bans
  if (isTeacherBanned(teachers, teacherName, day, lessonNum)) {
    return false;
  }

  // Check if busy in another class
  const conflict = getTeacherConflict(schedule, teacherName, day, lessonNum, excludeClass);
  return conflict === null;
}

/**
 * Check if parallel groups can coexist in the same slot.
 *
 * Two lessons can share a slot only if they are explicitly defined as parallel:
 * 1. Both have group property set and are different groups
 * 2. Formal check: newLesson.parallelGroup === existingLesson.group
 *    (the new lesson's requirement declares the existing group as its parallel)
 * 3. Groups table check: the Groups table entry for existingLesson.group has
 *    parallelGroup === newLesson.group (bidirectional lookup via Groups entity)
 *
 * Groups table is the authoritative source — no fallbacks.
 * Groups from the same parent class that are NOT defined as parallel (e.g. 10а(м)
 * and 10а(В.Е.) which belong to different parallel pairs) must not coexist.
 */
export function canLessonsCoexist(
  existingLesson: ScheduledLesson,
  newLesson: { group?: string; parallelGroup?: string },
  groups?: Group[]
): boolean {
  // If either doesn't have a group, they can't coexist
  if (!existingLesson.group || !newLesson.group) {
    return false;
  }

  // They must be different groups
  if (existingLesson.group === newLesson.group) {
    return false;
  }

  // Formal parallel group declaration on the new lesson's requirement
  if (newLesson.parallelGroup === existingLesson.group) {
    return true;
  }

  // Groups table lookup: check existingLesson.group's declared parallelGroup
  if (groups && groups.length > 0) {
    const existingGroupDef = groups.find(g => g.name === existingLesson.group);
    if (existingGroupDef?.parallelGroup === newLesson.group) {
      return true;
    }
    const newGroupDef = groups.find(g => g.name === newLesson.group);
    if (newGroupDef?.parallelGroup === existingLesson.group) {
      return true;
    }
  }

  return false;
}

/**
 * Check if a lesson can be assigned to a specific slot
 */
export function canAssignLesson(
  schedule: Schedule,
  teachers: Record<string, Teacher>,
  params: {
    className: string;
    day: Day;
    lessonNum: LessonNumber;
    teacherName: string;
    teacher2Name?: string;
    group?: string;
    parallelGroups?: string[];
  }
): AssignmentCheckResult {
  const { className, day, lessonNum, teacherName, group, parallelGroups } = params;

  // Check teacher ban
  if (isTeacherBanned(teachers, teacherName, day, lessonNum)) {
    return { allowed: false, reason: 'teacher_banned' };
  }

  // Check teacher2 ban
  if (params.teacher2Name && isTeacherBanned(teachers, params.teacher2Name, day, lessonNum)) {
    return { allowed: false, reason: 'teacher_banned' };
  }

  // Check if class slot is occupied
  const existingLessons = getSlotLessons(schedule, className, day, lessonNum);
  if (existingLessons.length > 0) {
    // Allow if this is a group lesson and existing lessons are parallel groups
    if (group && parallelGroups) {
      const canCoexist = existingLessons.every(
        existing => existing.group && parallelGroups.includes(existing.group)
      );
      if (!canCoexist) {
        return { allowed: false, reason: 'class_occupied' };
      }
    } else {
      return { allowed: false, reason: 'class_occupied' };
    }
  }

  // Check if teacher is busy in another class
  const conflict = getTeacherConflict(schedule, teacherName, day, lessonNum, className);
  if (conflict) {
    return {
      allowed: false,
      reason: 'teacher_busy',
      conflictClass: conflict.className,
      conflictSubject: conflict.subject,
    };
  }

  // Check if teacher2 is busy in another class
  if (params.teacher2Name) {
    const conflict2 = getTeacherConflict(schedule, params.teacher2Name, day, lessonNum, className);
    if (conflict2) {
      return {
        allowed: false,
        reason: 'teacher_busy',
        conflictClass: conflict2.className,
        conflictSubject: conflict2.subject,
      };
    }
  }

  return { allowed: true };
}

// ---------------------------------------------------------------------------
// getCellStatus helpers — each returns a status or null (= check not triggered)
// ---------------------------------------------------------------------------

function checkSameLesson(
  existingLessons: ScheduledLesson[],
  selectedLesson: LessonRequirement,
): CellStatusInfo | null {
  for (const lesson of existingLessons) {
    if (
      lesson.subject === selectedLesson.subject &&
      lesson.teacher === selectedLesson.teacher &&
      (selectedLesson.type === 'class' || lesson.group === selectedLesson.classOrGroup)
    ) {
      return { status: 'same' };
    }
  }
  return null;
}

function checkTeacherBanned(
  teachers: Record<string, Teacher>,
  selectedLesson: LessonRequirement,
  day: Day,
  lessonNum: LessonNumber,
): CellStatusInfo | null {
  if (isTeacherBanned(teachers, selectedLesson.teacher, day, lessonNum)) {
    return { status: 'teacher_banned' };
  }
  if (selectedLesson.teacher2 && isTeacherBanned(teachers, selectedLesson.teacher2, day, lessonNum)) {
    return { status: 'teacher_banned' };
  }
  return null;
}

function checkTeacherBusy(
  schedule: Schedule,
  selectedLesson: LessonRequirement,
  className: string,
  day: Day,
  lessonNum: LessonNumber,
  partnerClassNames?: Set<string>,
): CellStatusInfo | null {
  const conflict = getTeacherConflict(schedule, selectedLesson.teacher, day, lessonNum, className);
  if (conflict) {
    if (partnerClassNames?.has(conflict.className)) {
      return { status: 'partner_busy', teacherName: selectedLesson.teacher };
    }
    return { status: 'teacher_busy', conflictClass: conflict.className, conflictSubject: conflict.subject };
  }
  if (selectedLesson.teacher2) {
    const conflict2 = getTeacherConflict(schedule, selectedLesson.teacher2, day, lessonNum, className);
    if (conflict2) {
      if (partnerClassNames?.has(conflict2.className)) {
        return { status: 'partner_busy', teacherName: selectedLesson.teacher2 };
      }
      return { status: 'teacher_busy', conflictClass: conflict2.className, conflictSubject: conflict2.subject };
    }
  }
  return null;
}

function checkPartnerBusy(
  partnerBusySet: Set<string> | undefined,
  selectedLesson: LessonRequirement,
  day: Day,
  lessonNum: LessonNumber,
): CellStatusInfo | null {
  if (!partnerBusySet) return null;
  if (partnerBusySet.has(`${selectedLesson.teacher}|${day}|${lessonNum}`)) {
    return { status: 'partner_busy', teacherName: selectedLesson.teacher };
  }
  if (selectedLesson.teacher2 && partnerBusySet.has(`${selectedLesson.teacher2}|${day}|${lessonNum}`)) {
    return { status: 'partner_busy', teacherName: selectedLesson.teacher2 };
  }
  return null;
}

function checkClassOccupied(
  existingLessons: ScheduledLesson[],
  selectedLesson: LessonRequirement,
  groups?: Group[],
): CellStatusInfo | null {
  if (existingLessons.length === 0) return null;
  if (selectedLesson.type === 'group') {
    const allCanCoexist = existingLessons.every(
      existing => canLessonsCoexist(existing, {
        group: selectedLesson.classOrGroup,
        parallelGroup: selectedLesson.parallelGroup,
      }, groups)
    );
    return allCanCoexist ? null : { status: 'class_occupied' };
  }
  return { status: 'class_occupied' };
}

/**
 * Get the cell status for display (color coding)
 * Used when a lesson is selected from the unscheduled list
 *
 * Priority order:
 * 1. same → blue
 * 2. teacher_banned → pink
 * 3. teacher_busy → orange (or partner_busy if conflict is in partner class)
 * 4. partner_busy → gray
 * 5. class_occupied → cream
 * 6. available → white
 */
export function getCellStatus(
  schedule: Schedule,
  teachers: Record<string, Teacher>,
  selectedLesson: LessonRequirement,
  className: string,
  day: Day,
  lessonNum: LessonNumber,
  partnerBusySet?: Set<string>,
  groups?: Group[],
  partnerClassNames?: Set<string>
): CellStatusInfo {
  const existingLessons = getSlotLessons(schedule, className, day, lessonNum);

  return (
    checkSameLesson(existingLessons, selectedLesson) ??
    checkTeacherBanned(teachers, selectedLesson, day, lessonNum) ??
    checkTeacherBusy(schedule, selectedLesson, className, day, lessonNum, partnerClassNames) ??
    checkPartnerBusy(partnerBusySet, selectedLesson, day, lessonNum) ??
    checkClassOccupied(existingLessons, selectedLesson, groups) ??
    { status: 'available' }
  );
}

/**
 * Validate entire schedule for conflicts
 * Returns list of all conflicts found
 */
export interface ScheduleConflict {
  type:
    | 'teacher_double_booked'
    | 'teacher_partner_busy'
    | 'room_double_booked'
    | 'class_double_booked'
    | 'force_override_ban';
  day: Day;
  lessonNum: LessonNumber;
  details: string;
  acknowledgeable: boolean;
}

export interface ScheduleValidationOptions {
  rooms?: Record<string, Room>;
  classes?: SchoolClass[];
  groups?: Group[];
  partnerBusySet?: Set<string>;
}

export function validateSchedule(
  schedule: Schedule,
  teachers: Record<string, Teacher>,
  partnerClassNames?: Set<string>,
  options: ScheduleValidationOptions = {}
): ScheduleConflict[] {
  const conflicts: ScheduleConflict[] = [];
  const days = DAYS;
  const classStudentCounts = new Map(
    (options.classes ?? []).map(schoolClass => [schoolClass.name, schoolClass.studentCount ?? 0])
  );

  for (const day of days) {
    const lessonNums = new Set<LessonNumber>();

    // Collect all lesson numbers
    for (const classSchedule of Object.values(schedule)) {
      const daySchedule = classSchedule[day];
      if (daySchedule) {
        for (const lessonNum of Object.keys(daySchedule).map(Number) as LessonNumber[]) {
          lessonNums.add(lessonNum);
        }
      }
    }

    for (const lessonNum of lessonNums) {
      const teacherAssignments = new Map<string, { className: string; lesson: ScheduledLesson }[]>();
      const roomAssignments = new Map<string, { className: string; lesson: ScheduledLesson }[]>();

      forEachSlotAt(schedule, day, lessonNum, (className, lessons) => {
        if (partnerClassNames?.has(className)) return;

        const lessonsWithoutOverrides = lessons.filter(lesson => !lesson.forceOverride);
        const classHasConflict = hasClassConflict(lessons, options.groups);
        const overrideCausedClassConflict =
          classHasConflict &&
          lessons.some(lesson => lesson.forceOverride) &&
          !hasClassConflict(lessonsWithoutOverrides, options.groups);
        if (overrideCausedClassConflict) {
          conflicts.push({
            type: 'class_double_booked',
            day,
            lessonNum,
            details: `${className}: ${lessons.map(lesson => lesson.subject).join(', ')}`,
            acknowledgeable: true,
          });
        }

        for (const lesson of lessons) {
          const existing = teacherAssignments.get(lesson.teacher) ?? [];
          existing.push({ className, lesson });
          teacherAssignments.set(lesson.teacher, existing);

          if (lesson.teacher2) {
            const existing2 = teacherAssignments.get(lesson.teacher2) ?? [];
            existing2.push({ className, lesson });
            teacherAssignments.set(lesson.teacher2, existing2);
          }

          if (lesson.room) {
            const roomExisting = roomAssignments.get(lesson.room) ?? [];
            roomExisting.push({ className, lesson });
            roomAssignments.set(lesson.room, roomExisting);
          }

          if (lesson.forceOverride) {
            const partnerBusyTeachers = [lesson.teacher, lesson.teacher2]
              .filter((teacher): teacher is string => Boolean(teacher))
              .filter(teacher => options.partnerBusySet?.has(`${teacher}|${day}|${lessonNum}`));
            if (partnerBusyTeachers.length > 0) {
              conflicts.push({
                type: 'teacher_partner_busy',
                day,
                lessonNum,
                details: `${partnerBusyTeachers.join(', ')} (${className}, ${lesson.subject})`,
                acknowledgeable: true,
              });
            }

            const bannedTeachers: string[] = [];
            if (isTeacherBanned(teachers, lesson.teacher, day, lessonNum)) {
              bannedTeachers.push(lesson.teacher);
            }
            if (lesson.teacher2 && isTeacherBanned(teachers, lesson.teacher2, day, lessonNum)) {
              bannedTeachers.push(lesson.teacher2);
            }
            if (bannedTeachers.length > 0) {
              conflicts.push({
                type: 'force_override_ban',
                day,
                lessonNum,
                details: `${bannedTeachers.join(', ')} (${className}, ${lesson.subject})`,
                acknowledgeable: true,
              });
            }
          }
        }
      });

      for (const [teacher, assignments] of teacherAssignments) {
        const assignedClasses = assignments.map(assignment => assignment.className);
        if (assignedClasses.length > 1) {
          const regularClasses = assignments
            .filter(assignment => !assignment.lesson.forceOverride)
            .map(assignment => assignment.className);
          conflicts.push({
            type: 'teacher_double_booked',
            day,
            lessonNum,
            details: `${teacher} assigned to ${assignedClasses.join(', ')}`,
            acknowledgeable:
              assignments.some(assignment => assignment.lesson.forceOverride) &&
              regularClasses.length <= 1,
          });
        }
      }

      for (const [roomName, assignments] of roomAssignments) {
        const room = Object.values(options.rooms ?? {}).find(candidate => candidate.shortName === roomName);
        if (!room || !assignments.some(assignment => assignment.lesson.forceOverride)) continue;

        const regularAssignments = assignments.filter(assignment => !assignment.lesson.forceOverride);
        if (
          hasRoomConflict(assignments, room, classStudentCounts) &&
          !hasRoomConflict(regularAssignments, room, classStudentCounts)
        ) {
          conflicts.push({
            type: 'room_double_booked',
            day,
            lessonNum,
            details: `${roomName}: ${[...new Set(assignments.map(assignment => assignment.className))].join(', ')}`,
            acknowledgeable: true,
          });
        }
      }
    }
  }

  return conflicts;
}

function hasClassConflict(lessons: ScheduledLesson[], groups?: Group[]): boolean {
  for (let first = 0; first < lessons.length; first += 1) {
    for (let second = first + 1; second < lessons.length; second += 1) {
      const firstLesson = lessons[first];
      const secondLesson = lessons[second];
      const coexist =
        canLessonsCoexist(firstLesson, { group: secondLesson.group }, groups) ||
        canLessonsCoexist(secondLesson, { group: firstLesson.group }, groups);
      if (!coexist) return true;
    }
  }
  return false;
}

function hasRoomConflict(
  assignments: { className: string; lesson: ScheduledLesson }[],
  room: Room,
  classStudentCounts: Map<string, number>
): boolean {
  const classNames = [...new Set(assignments.map(assignment => assignment.className))];
  if (classNames.length > (room.multiClass ?? 1)) return true;
  if (!room.capacity) return false;
  const studentCount = classNames.reduce((total, className) => total + classRoomStudentCount(
    classStudentCounts.get(className),
    assignments.filter(assignment => assignment.className === className).map(assignment => assignment.lesson),
  ), 0);
  return studentCount > room.capacity;
}

/**
 * A gap ("окно") in the schedule: an empty slot between two occupied slots in the same day
 */
export interface ScheduleGap {
  type: 'class' | 'teacher' | 'group';
  name: string; // class name, teacher name, or group name
  day: Day;
  lessonNum: LessonNumber;
}

/**
 * Find all gaps (windows) in the schedule for classes.
 * A gap is an empty cell between the first and last occupied cell of the same day.
 *
 * Z28-1: Group-level gap rule (revised):
 *   A group has a window at slot S when:
 *   1. Slot S has exactly one group's lesson (the partner group is absent, no class-wide lesson).
 *   2. There is a "full-class" slot before S AND after S on the same day.
 *   "Full-class" = class-wide lesson (no group) OR two or more different group lessons.
 *   "Group pair" = two groups that appear together in the same slot (same subject split).
 *   Only paired groups are considered — groups from different subject splits are not compared.
 */
export function findGaps(
  schedule: Schedule,
  _teachers: Record<string, Teacher>,
  excludeClasses?: Set<string>,
  groups?: Group[]
): ScheduleGap[] {
  const gaps: ScheduleGap[] = [];

  // Pre-compute ALL group pairs once before the loop:
  //   • Static pairs from the Groups table (authoritative source).
  //   • Dynamic pairs discovered from co-scheduled groups across the whole schedule.
  // Building this once avoids O(classes × days) Map copies in the inner loop.
  const groupPairs = new Map<string, Set<string>>();
  for (const group of groups ?? []) {
    if (group.parallelGroup) {
      if (!groupPairs.has(group.name)) groupPairs.set(group.name, new Set());
      groupPairs.get(group.name)!.add(group.parallelGroup);
    }
  }
  for (const [, classDays] of Object.entries(schedule)) {
    for (const day of DAYS) {
      for (const n of LESSON_NUMBERS) {
        const lessons = classDays[day]?.[n]?.lessons ?? [];
        const groupsInSlot = [...new Set(
          lessons.map(l => l.group).filter((g): g is string => Boolean(g))
        )];
        if (groupsInSlot.length >= 2) {
          for (const g of groupsInSlot) {
            for (const other of groupsInSlot) {
              if (g !== other) {
                if (!groupPairs.has(g)) groupPairs.set(g, new Set());
                groupPairs.get(g)!.add(other);
              }
            }
          }
        }
      }
    }
  }

  for (const [className, days] of Object.entries(schedule)) {
    if (excludeClasses?.has(className)) continue;
    for (const day of DAYS) {
      // Class-level gaps
      const occupied = LESSON_NUMBERS.filter(
        n => (days[day]?.[n]?.lessons?.length ?? 0) > 0
      );
      if (occupied.length >= 2) {
        const min = occupied[0];
        const max = occupied[occupied.length - 1];
        for (const n of LESSON_NUMBERS) {
          if (n > min && n < max && !occupied.includes(n)) {
            gaps.push({ type: 'class', name: className, day, lessonNum: n });
          }
        }
      }

      if (groupPairs.size === 0) continue; // No paired groups known — skip group-gap checks.

      // Z28-1/Z32: Group-level gaps — report when a single-group slot S leaves the absent
      // partner group sandwiched: the partner must have a lesson (class-wide OR their own group)
      // both BEFORE and AFTER slot S on the same day.
      //
      // This handles the case of two consecutive different-group slots (e.g. slot 5 = В.Е.,
      // slot 6 = Ю.И.) where neither is "full-class" — Ю.И. still has a window at slot 5
      // because Ю.И. has class-wide lessons before (1-4) and their own lesson after (slot 6).
      for (const n of LESSON_NUMBERS) {
        const lessons = days[day]?.[n]?.lessons ?? [];
        if (lessons.length === 0) continue;
        if (lessons.some(l => !l.group)) continue; // Full-class slot — skip.

        const groupsAtSlot = new Set(
          lessons.map(l => l.group).filter((g): g is string => Boolean(g))
        );
        if (groupsAtSlot.size !== 1) continue; // Two or more groups present — full-class, skip.

        const [presentGroup] = groupsAtSlot;
        const partners = groupPairs.get(presentGroup);
        if (!partners) continue; // No known partner for this group — skip.

        // Report a window for each absent partner if the partner has a lesson
        // (class-wide OR the partner's own group) both before AND after slot n.
        for (const partner of partners) {
          const hasBefore = LESSON_NUMBERS.some(m => {
            if (m >= n) return false;
            const mLessons = days[day]?.[m]?.lessons ?? [];
            return mLessons.some(l => !l.group) || mLessons.some(l => l.group === partner);
          });
          if (!hasBefore) continue;
          const hasAfter = LESSON_NUMBERS.some(m => {
            if (m <= n) return false;
            const mLessons = days[day]?.[m]?.lessons ?? [];
            return mLessons.some(l => !l.group) || mLessons.some(l => l.group === partner);
          });
          if (!hasAfter) continue;
          gaps.push({ type: 'group', name: partner, day, lessonNum: n });
        }
      }
    }
  }

  return gaps;
}

/**
 * Suggest classes to exclude from gap search based on heuristics:
 * - Names without leading digit (home-schooled students, e.g. "Иванов")
 * - Elementary grades 1-4 (e.g. "1а", "2б")
 */
export function suggestGapExclusions(classNames: string[]): string[] {
  return classNames.filter(name => !/^\d/.test(name) || /^[1-4]\D/.test(name));
}
