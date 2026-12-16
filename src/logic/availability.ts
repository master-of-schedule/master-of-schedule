/**
 * Availability functions for rooms and teachers
 * Pure functions for finding what's available at a given time
 */

import type {
  Schedule,
  LessonRequirement,
  Teacher,
  Room,
  SchoolClass,
  Day,
  LessonNumber,
} from '@/types';
import { forEachSlotAt } from './traversal';
import { isTeacherFree } from './validation';
import { getUnscheduledLessons } from './counting';
import { findRequirementForScheduledLesson } from './lessonRequirementMatching';
import { getRequirementIdentityKey, getScheduledLessonIdentityKey } from './lessonIdentity';
import { classRoomStudentCount } from './roomPickerStudentCount';

function getRoomClassesAtSlot(
  schedule: Schedule,
  day: Day,
  lessonNum: LessonNumber
): Map<string, Set<string>> {
  const roomClasses = new Map<string, Set<string>>();
  forEachSlotAt(schedule, day, lessonNum, (className, lessons) => {
    for (const lesson of lessons) {
      if (!lesson.room) continue;
      if (!roomClasses.has(lesson.room)) roomClasses.set(lesson.room, new Set());
      roomClasses.get(lesson.room)!.add(className);
    }
  });
  return roomClasses;
}

/**
 * Count students per class and room at a slot. One group represents half a
 * class, while two distinct groups or a whole-class lesson represent all of it.
 */
interface RoomClassOccupancy {
  count: number;
  groups: Set<string>;
}

function getRoomStudentCount(
  schedule: Schedule,
  classes: SchoolClass[],
  day: Day,
  lessonNum: LessonNumber
): Map<string, Map<string, RoomClassOccupancy>> {
  const groupedLessons = new Map<string, Map<string, { group?: string }[]>>();
  forEachSlotAt(schedule, day, lessonNum, (className, lessons) => {
    for (const lesson of lessons) {
      if (!lesson.room) continue;
      if (!groupedLessons.has(lesson.room)) groupedLessons.set(lesson.room, new Map());
      const byClass = groupedLessons.get(lesson.room)!;
      if (!byClass.has(className)) byClass.set(className, []);
      byClass.get(className)!.push(lesson);
    }
  });
  const classSizes = new Map(classes.map(c => [c.name, c.studentCount]));
  const studentCounts = new Map<string, Map<string, RoomClassOccupancy>>();
  for (const [room, byClass] of groupedLessons) {
    studentCounts.set(room, new Map([...byClass].map(([className, lessons]) => [
      className, {
        count: classRoomStudentCount(classSizes.get(className), lessons),
        groups: new Set(lessons.map(lesson => lesson.group).filter((group): group is string => !!group)),
      },
    ])));
  }
  return studentCounts;
}

function roomCountAfterAssignment(
  counts: Map<string, Map<string, RoomClassOccupancy>>,
  roomName: string,
  classes: SchoolClass[],
  studentCount: number,
  targetClassName?: string,
  targetGroup?: string,
): number {
  const byClass = counts.get(roomName) ?? new Map<string, RoomClassOccupancy>();
  const existingTotal = [...byClass.values()].reduce((sum, occupancy) => sum + occupancy.count, 0);
  if (!targetClassName) return existingTotal + studentCount;
  const existingClass = byClass.get(targetClassName);
  if (targetGroup && existingClass?.groups.has(targetGroup)) return existingTotal;
  const alreadyCounted = existingClass?.count ?? 0;
  const fullClassCount = classes.find(item => item.name === targetClassName)?.studentCount;
  const newClassCount = fullClassCount == null
    ? alreadyCounted + studentCount
    : Math.min(fullClassCount, alreadyCounted + studentCount);
  return existingTotal - alreadyCounted + newClassCount;
}

/**
 * Get rooms that are occupied at a specific time
 */
export function getOccupiedRooms(
  schedule: Schedule,
  day: Day,
  lessonNum: LessonNumber
): Set<string> {
  const occupied = new Set<string>();

  forEachSlotAt(schedule, day, lessonNum, (_className, lessons) => {
    for (const lesson of lessons) {
      if (lesson.room) {
        occupied.add(lesson.room);
      }
    }
  });

  return occupied;
}

/**
 * Get available rooms at a specific time
 * Considers room capacity and multi-class capability
 */
export function getAvailableRooms(
  schedule: Schedule,
  rooms: Record<string, Room>,
  day: Day,
  lessonNum: LessonNumber,
  classes?: SchoolClass[],
  studentCount?: number,
  targetClassName?: string,
  targetGroup?: string,
): Room[] {
  const roomClasses = getRoomClassesAtSlot(schedule, day, lessonNum);

  // Optionally compute student counts for capacity check
  const studentCounts = classes && studentCount != null
    ? getRoomStudentCount(schedule, classes, day, lessonNum)
    : null;

  const available: Room[] = [];

  for (const room of Object.values(rooms)) {
    const currentClasses = roomClasses.get(room.shortName) ?? new Set<string>();
    const currentUsage = currentClasses.size;
    const maxUsage = room.multiClass ?? 1;
    const targetAlreadyCounted = targetClassName ? currentClasses.has(targetClassName) : false;

    // Room is available if it hasn't reached its multi-class limit
    if (currentUsage < maxUsage || targetAlreadyCounted) {
      // Check student capacity if both classes and studentCount provided
      if (studentCounts && studentCount != null && room.capacity) {
        if (roomCountAfterAssignment(studentCounts, room.shortName, classes!, studentCount, targetClassName, targetGroup) > room.capacity) {
          continue;
        }
      }
      available.push(room);
    }
  }

  // Sort by full name for consistent display
  return available.sort((a, b) => a.fullName.localeCompare(b.fullName, 'ru'));
}

/**
 * Check if a specific room is available at a time
 */
export function isRoomAvailable(
  schedule: Schedule,
  rooms: Record<string, Room>,
  roomShortName: string,
  day: Day,
  lessonNum: LessonNumber,
  classes?: SchoolClass[],
  studentCount?: number,
  targetClassName?: string,
  targetGroup?: string,
): boolean {
  const room = Object.values(rooms).find(r => r.shortName === roomShortName);
  if (!room) return false;

  const roomClasses = getRoomClassesAtSlot(schedule, day, lessonNum);
  const currentClasses = roomClasses.get(roomShortName) ?? new Set<string>();
  const currentUsage = currentClasses.size;
  const maxUsage = room.multiClass ?? 1;
  const targetAlreadyCounted = targetClassName ? currentClasses.has(targetClassName) : false;
  if (currentUsage >= maxUsage && !targetAlreadyCounted) return false;

  // Check student capacity if both classes and studentCount provided
  if (classes && studentCount != null && room.capacity) {
    const studentCounts = getRoomStudentCount(schedule, classes, day, lessonNum);
    if (roomCountAfterAssignment(studentCounts, roomShortName, classes, studentCount, targetClassName, targetGroup) > room.capacity) return false;
  }

  return true;
}

/**
 * Get lessons that can be assigned to a specific slot
 * Returns both unscheduled lessons and already-scheduled lessons that could be moved
 */
export interface AvailableLessonsResult {
  /** Lessons from unscheduled list that can be placed here */
  unscheduled: LessonRequirement[];
  /** Already-scheduled lessons that could be moved here (teacher is free) */
  movable: {
    lesson: LessonRequirement;
    fromDay: Day;
    fromLessonNum: LessonNumber;
  }[];
}

export interface ExcludeLesson {
  subject: string;
  teacher: string;
  teacher2?: string;
  group?: string;
}

function toTeacherSet(value?: string | readonly string[]): Set<string> {
  return new Set(value == null ? [] : typeof value === 'string' ? [value] : value);
}

function hasBlockedTeacher(
  lesson: { teacher: string; teacher2?: string },
  excluded: ReadonlySet<string>,
  unavailable: ReadonlySet<string>,
): boolean {
  return [lesson.teacher, lesson.teacher2].some(name => !!name && (excluded.has(name) || unavailable.has(name)));
}

export function getAvailableLessonsForSlot(
  requirements: LessonRequirement[],
  schedule: Schedule,
  teachers: Record<string, Teacher>,
  className: string,
  day: Day,
  lessonNum: LessonNumber,
  excludeLesson?: ExcludeLesson,
  unavailableTeachers: ReadonlySet<string> = new Set(),
): AvailableLessonsResult {
  const result: AvailableLessonsResult = {
    unscheduled: [],
    movable: [],
  };

  const seenKeys = new Set<string>();
  const excludedTeachers = new Set([excludeLesson?.teacher, excludeLesson?.teacher2].filter(Boolean) as string[]);

  // Helper to check if a lesson matches the excluded lesson
  const isExcluded = (subject: string, teacher: string, group?: string) => {
    if (!excludeLesson) return false;
    return (
      subject === excludeLesson.subject &&
      teacher === excludeLesson.teacher &&
      (group ?? undefined) === (excludeLesson.group ?? undefined)
    );
  };

  // Get unscheduled lessons whose teachers are free
  const unscheduledList = getUnscheduledLessons(requirements, schedule, className);

  for (const { requirement } of unscheduledList) {
    const group = requirement.type === 'group' ? requirement.classOrGroup : undefined;
    const key = getRequirementIdentityKey(requirement);
    if (seenKeys.has(key)) continue;

    // Skip if this is the excluded lesson
    if (isExcluded(requirement.subject, requirement.teacher, group)) continue;

    // Skip lessons from the same teacher being replaced (pointless replacement)
    if (hasBlockedTeacher(requirement, excludedTeachers, unavailableTeachers)) continue;

    if (isTeacherFree(schedule, teachers, requirement.teacher, day, lessonNum, className)) {
      // Also check teacher2 if present
      if (requirement.teacher2 && !isTeacherFree(schedule, teachers, requirement.teacher2, day, lessonNum, className)) {
        continue;
      }
      seenKeys.add(key);
      result.unscheduled.push(requirement);
    }
  }

  // Get already-scheduled lessons that could be moved here
  // Unlike unscheduled, show ALL slots for the same lesson (not just first)
  const classSchedule = schedule[className];
  if (classSchedule) {
    for (const [existingDay, daySchedule] of Object.entries(classSchedule)) {
      if (!daySchedule) continue;

      for (const [existingLessonNum, slot] of Object.entries(daySchedule)) {
        // Skip the target slot
        if (existingDay === day && Number(existingLessonNum) === lessonNum) continue;

        for (const lesson of slot?.lessons ?? []) {
          // Skip if this is the excluded lesson
          if (isExcluded(lesson.subject, lesson.teacher, lesson.group)) continue;

          // Skip lessons from the same teacher being replaced (pointless replacement)
          if (hasBlockedTeacher(lesson, excludedTeachers, unavailableTeachers)) continue;

          if (isTeacherFree(schedule, teachers, lesson.teacher, day, lessonNum, className)) {
            // Also check teacher2 if present
            if (lesson.teacher2 && !isTeacherFree(schedule, teachers, lesson.teacher2, day, lessonNum, className)) {
              continue;
            }

            const key = getScheduledLessonIdentityKey(className, lesson);

            // Mark as seen so it won't appear in unscheduled too
            seenKeys.add(key);

            const req = findRequirementForScheduledLesson(requirements, lesson, className);

            if (req) {
              result.movable.push({
                lesson: req,
                fromDay: existingDay as Day,
                fromLessonNum: Number(existingLessonNum) as LessonNumber,
              });
            }
          }
        }
      }
    }
  }

  return result;
}

/**
 * Get teachers who can substitute for a subject
 * Returns teachers who:
 * 1. Have this subject in their subjects list
 * 2. Are free at the specified time
 */
export function getSubstituteTeachers(
  schedule: Schedule,
  teachers: Record<string, Teacher>,
  subject: string,
  day: Day,
  lessonNum: LessonNumber,
  excludeClass: string,
  excludeTeachers?: string | readonly string[],
  unavailableTeachers: ReadonlySet<string> = new Set(),
): Teacher[] {
  const substitutes: Teacher[] = [];
  const excluded = toTeacherSet(excludeTeachers);

  for (const teacher of Object.values(teachers)) {
    // Skip the teacher being replaced
    if (excluded.has(teacher.name) || unavailableTeachers.has(teacher.name)) continue;

    // Check if teacher can teach this subject
    if (!teacher.subjects.includes(subject)) continue;

    // Check if teacher is free
    if (isTeacherFree(schedule, teachers, teacher.name, day, lessonNum, excludeClass)) {
      substitutes.push(teacher);
    }
  }

  // Sort by name
  return substitutes.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

/**
 * Get all teachers who are free at a given slot, regardless of subject.
 * Excludes teachers already listed in substituteTeacherNames (those who teach the subject).
 * Used for the "Другие (проф.)" section in the replacement picker.
 */
export function getFreeTeachersAtSlot(
  schedule: Schedule,
  teachers: Record<string, Teacher>,
  day: Day,
  lessonNum: LessonNumber,
  excludeTeachers?: string | readonly string[],
  substituteTeacherNames?: string[],
  unavailableTeachers: ReadonlySet<string> = new Set(),
): Teacher[] {
  const excludeSet = new Set(substituteTeacherNames ?? []);
  for (const name of toTeacherSet(excludeTeachers)) excludeSet.add(name);
  const result: Teacher[] = [];

  for (const teacher of Object.values(teachers)) {
    if (unavailableTeachers.has(teacher.name)) continue;
    if (excludeSet.has(teacher.name)) continue;
    if (isTeacherFree(schedule, teachers, teacher.name, day, lessonNum, '')) {
      result.push(teacher);
    }
  }

  return result.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

/**
 * Get all classes where a teacher has lessons at a specific time
 * Used for "where is teacher busy" display
 */
export function getTeacherClassesAtTime(
  schedule: Schedule,
  teacherName: string,
  day: Day,
  lessonNum: LessonNumber
): { className: string; subject: string; room: string }[] {
  const classes: { className: string; subject: string; room: string }[] = [];

  forEachSlotAt(schedule, day, lessonNum, (className, lessons) => {
    for (const lesson of lessons) {
      if (lesson.teacher === teacherName || lesson.teacher2 === teacherName) {
        classes.push({
          className,
          subject: lesson.subject,
          room: lesson.room,
        });
      }
    }
  });

  return classes;
}
