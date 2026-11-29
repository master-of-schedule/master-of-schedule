import type { ExportData } from './import-export';

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');
const optionalStrings = (value: unknown): boolean => value === undefined || strings(value);
const optionalString = (value: unknown): boolean => value === undefined || typeof value === 'string';
const optionalBoolean = (value: unknown): boolean => value === undefined || typeof value === 'boolean';
const validDate = (value: unknown): boolean => string(value) && !Number.isNaN(Date.parse(value));

function invalid(location: string): never {
  throw new Error(`Файл повреждён: неверные данные в разделе «${location}».`);
}

function validRequirement(value: unknown): boolean {
  if (!record(value)) return false;
  return string(value.id) && (value.type === 'class' || value.type === 'group') &&
    string(value.classOrGroup) && string(value.subject) && string(value.teacher) &&
    typeof value.countPerWeek === 'number' && Number.isFinite(value.countPerWeek) && value.countPerWeek >= 0 &&
    optionalString(value.teacher2) && optionalString(value.className) && optionalString(value.parallelGroup);
}

function validLesson(value: unknown): boolean {
  if (!record(value)) return false;
  return string(value.id) && string(value.requirementId) && string(value.subject) &&
    string(value.teacher) && typeof value.room === 'string' &&
    optionalString(value.teacher2) && optionalString(value.originalTeacher) && optionalString(value.group) &&
    optionalBoolean(value.isSubstitution) && optionalBoolean(value.isUnionSubstitution) && optionalBoolean(value.forceOverride);
}

function validSubstitution(value: unknown): boolean {
  if (!record(value)) return false;
  return string(value.id) && string(value.originalTeacher) && string(value.replacingTeacher) &&
    validDate(value.date) && ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'].includes(value.day as string) &&
    Number.isInteger(value.lessonNum) && Number(value.lessonNum) >= 1 && Number(value.lessonNum) <= 8 &&
    string(value.classOrGroup) && string(value.subject);
}

function validSchedule(value: unknown): boolean {
  if (!record(value)) return false;
  for (const days of Object.values(value)) {
    if (!record(days)) return false;
    for (const [day, slots] of Object.entries(days)) {
      if (!['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'].includes(day) || !record(slots)) return false;
      for (const [number, slot] of Object.entries(slots)) {
        if (!/^[1-8]$/.test(number) || !record(slot) || !Array.isArray(slot.lessons) || !slot.lessons.every(validLesson)) return false;
      }
    }
  }
  return true;
}

/** Validate migrated JSON before any write or import preview. */
export function validateExportData(data: ExportData): void {
  if (!validDate(data.exportedAt)) invalid('Дата экспорта');
  if (!Array.isArray(data.teachers) || !data.teachers.every(teacher => record(teacher) &&
    string(teacher.id) && string(teacher.name) && record(teacher.bans) && strings(teacher.subjects))) invalid('Учителя');
  if (!Array.isArray(data.rooms) || !data.rooms.every(room => record(room) &&
    string(room.id) && string(room.fullName) && string(room.shortName))) invalid('Кабинеты');
  if (!Array.isArray(data.classes) || !data.classes.every(cls => record(cls) && string(cls.id) && string(cls.name))) invalid('Классы');
  if (!Array.isArray(data.groups) || !data.groups.every(group => record(group) &&
    string(group.id) && string(group.name) && string(group.className) && typeof group.index === 'string')) invalid('Группы');
  if (!Array.isArray(data.lessonLists) || !data.lessonLists.every(list => record(list) && string(list.id) && string(list.name))) invalid('Списки занятий');
  if (!Array.isArray(data.lessonRequirements) || !data.lessonRequirements.every(validRequirement)) invalid('Занятия');
  if (!Array.isArray(data.scheduleVersions)) invalid('Расписания');
  if (data.settings !== undefined && (!record(data.settings) ||
      !optionalStrings(data.settings.gapExcludedClasses) || !optionalStrings(data.settings.customSubjects) ||
      !optionalString(data.settings.selectedLessonListId))) invalid('Настройки');
  if (new Set(data.lessonRequirements.map(item => item.id)).size !== data.lessonRequirements.length) invalid('Занятия');
  if (new Set(data.scheduleVersions.map(item => item.id)).size !== data.scheduleVersions.length) invalid('Расписания');

  for (const version of data.scheduleVersions) {
    if (!record(version) || !string(version.id) || !string(version.name) ||
        !['template', 'technical', 'weekly'].includes(version.type as string) ||
        !validDate(version.createdAt) || !validSchedule(version.schedule) ||
        (version.mondayDate !== undefined && !validDate(version.mondayDate)) ||
        !optionalString(version.baseTemplateId) ||
        !Array.isArray(version.substitutions) ||
        !version.substitutions.every(validSubstitution) ||
        (version.temporaryLessons !== undefined && (!Array.isArray(version.temporaryLessons) || !version.temporaryLessons.every(validRequirement))) ||
        (version.removedLessons !== undefined && (!Array.isArray(version.removedLessons) || !version.removedLessons.every(item =>
          record(item) && string(item.id) && string(item.className) &&
          ['temporary', 'withdrawn', 'sick', 'completed'].includes(item.reason as string) &&
          validRequirement(item.requirement) && validLesson(item.lesson)))) ||
        (version.sickLeaves !== undefined && (!Array.isArray(version.sickLeaves) || !version.sickLeaves.every(item =>
          record(item) && string(item.teacher) && ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'].includes(item.day as string)))) ||
        !optionalStrings(version.acknowledgedConflictKeys)) invalid(`Расписание: ${record(version) && string(version.name) ? version.name : 'без названия'}`);
  }
}
