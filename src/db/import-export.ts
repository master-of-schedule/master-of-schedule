/**
 * Import/Export functionality
 * Handles JSON and Excel file operations
 */

import * as XLSX from 'xlsx';
import type {
  Teacher,
  Room,
  SchoolClass,
  Group,
  LessonRequirement,
  LessonList,
  Version,
  DayBans,
  Day,
  LessonNumber,
} from '@/types';
import { db, getSettings } from './database';
import { replaceAllData, getAllData } from './data';
import { inferRoomShortName } from '@/utils/roomUtils';
import { getRequirementClassName } from '@/utils/classNames';
import { migrateLegacyLessonStatuses } from '@/logic/weeklyLessonState';
import { generateId } from '@/utils/generateId';
import { migrateSingleLessonList, AUTUMN_LESSON_LIST_ID } from '@/logic/lessonLists';
import { requirementsForList } from '@/logic/lessonLists';
import { validateExportData } from './validateExport';

// ============ JSON Export/Import ============

export const CURRENT_SCHEMA_VERSION = '3.11';

export interface ExportData {
  version: string;
  exportedAt: string;
  teachers: Teacher[];
  rooms: Room[];
  classes: SchoolClass[];
  groups: Group[];
  lessonRequirements: LessonRequirement[];
  lessonLists: LessonList[];
  scheduleVersions: Version[];
  settings?: {
    gapExcludedClasses?: string[];
    customSubjects?: string[];
    selectedLessonListId?: string;
  };
}

/** Summary of an export file's contents for preview before import */
export interface ExportSummary {
  version: string;
  exportedAt: string;
  teacherCount: number;
  roomCount: number;
  classCount: number;
  groupCount: number;
  requirementCount: number;
  versionCount: number;
}

function compareSchemaVersions(a: string, b: string): number {
  const left = a.split('.').map(part => Number.parseInt(part, 10));
  const right = b.split('.').map(part => Number.parseInt(part, 10));
  const length = Math.max(left.length, right.length);

  for (let index = 0; index < length; index++) {
    const leftPart = left[index] ?? 0;
    const rightPart = right[index] ?? 0;
    if (Number.isNaN(leftPart) || Number.isNaN(rightPart)) {
      return a.localeCompare(b, undefined, { numeric: true });
    }
    if (leftPart !== rightPart) return leftPart - rightPart;
  }

  return 0;
}

/**
 * Migration functions: key is the version to migrate FROM.
 * Each function transforms data to the next version.
 * Example: '3.0' migrates 3.0 → 3.1
 */
const migrations: Record<string, (data: ExportData) => ExportData> = {
  '3.0': (data) => ({
    ...data,
    version: '3.1',
    scheduleVersions: (data.scheduleVersions ?? []).map(v => ({
      ...v,
      temporaryLessons: v.temporaryLessons ?? [],
    })),
  }),
  '3.1': (data) => ({
    ...data,
    version: '3.2',
    // Teacher.defaultRoom is optional — no data transformation needed
  }),
  '3.2': (data) => ({
    ...data,
    version: '3.3',
    // ScheduledLesson.teacher2 is optional — no data transformation needed
  }),
  '3.3': (data) => ({
    ...data,
    version: '3.4',
    // Version.lessonStatuses is optional — no data transformation needed
  }),
  '3.4': (data) => ({
    ...data,
    version: '3.5',
    // Version.daysPerWeek is optional — no data transformation needed
  }),
  '3.5': (data) => ({
    ...data,
    version: '3.6',
    // Teacher.messenger is optional — no data transformation needed
  }),
  '3.6': (data) => ({
    ...data,
    version: '3.7',
    // settings.gapExcludedClasses is now exported — no data transformation needed
  }),
  '3.7': (data) => ({
    ...data,
    version: '3.8',
    // Version.acknowledgedConflictKeys is optional — no data transformation needed
  }),
  '3.8': (data) => ({
    ...data,
    version: '3.9',
    scheduleVersions: (data.scheduleVersions ?? []).map(v => ({
      ...v,
      removedLessons: v.removedLessons ?? [],
      sickLeaves: v.sickLeaves ?? [],
    })),
  }),
  '3.9': (data) => ({
    ...data,
    version: '3.10',
    scheduleVersions: (data.scheduleVersions ?? []).map(version => {
      let sequence = 0;
      return {
        ...version,
        removedLessons: migrateLegacyLessonStatuses(
          data.lessonRequirements ?? [],
          version.temporaryLessons ?? [],
          version.removedLessons ?? [],
          version.lessonStatuses,
          () => `migrated-completed-${version.id}-${++sequence}`,
        ),
        lessonStatuses: undefined,
      };
    }),
  }),
  '3.10': (data) => ({
    ...data,
    version: '3.11',
    ...migrateSingleLessonList(data.lessonRequirements ?? [], data.scheduleVersions ?? []),
  }),
};

/**
 * Parse and validate an export JSON string.
 * Returns the validated data or throws with a user-friendly message.
 */
export function parseExportData(jsonString: string): ExportData {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonString);
  } catch {
    throw new Error('Файл повреждён или имеет неверный формат.');
  }

  const data = raw as ExportData;

  if (!data || typeof data !== 'object') {
    throw new Error('Неизвестный формат файла.');
  }

  if (typeof data.version !== 'string' || !data.version) {
    throw new Error('Неизвестный формат файла: отсутствует версия.');
  }

  // Reject files from newer versions
  if (compareSchemaVersions(data.version, CURRENT_SCHEMA_VERSION) > 0) {
    throw new Error(
      `Этот файл создан в более новой версии приложения (${data.version}). ` +
      `Обновите приложение для открытия этого файла.`
    );
  }

  // Run migration chain if needed
  let migrated = data;
  while (migrated.version !== CURRENT_SCHEMA_VERSION) {
    const migrateFn = migrations[migrated.version];
    if (!migrateFn) {
      throw new Error(
        `Не удалось обновить формат файла с версии ${migrated.version}. ` +
        `Обновите приложение.`
      );
    }
    try {
      migrated = migrateFn(migrated);
    } catch {
      throw new Error('Файл повреждён: не удалось прочитать данные старого формата.');
    }
  }

  if (!Array.isArray(migrated.lessonLists) || migrated.lessonLists.length === 0 ||
      !Array.isArray(migrated.lessonRequirements) || !Array.isArray(migrated.scheduleVersions)) {
    throw new Error('В файле отсутствуют списки занятий или расписания.');
  }
  validateExportData(migrated);
  const listIds = new Set(migrated.lessonLists.map(list => list.id));
  if (listIds.size !== migrated.lessonLists.length ||
      migrated.lessonLists.some(list => !list.id || !list.name?.trim()) ||
      migrated.lessonRequirements.some(req => !listIds.has(req.lessonListId ?? '')) ||
      migrated.scheduleVersions.some(version => !listIds.has(version.lessonListId ?? ''))) {
    throw new Error('В файле нарушены связи расписаний со списками занятий.');
  }
  return {
    ...migrated,
    scheduleVersions: migrated.scheduleVersions.map(version => {
      const cleaned = { ...version } as Version & { lessonListSnapshot?: unknown };
      delete cleaned.lessonListSnapshot;
      return cleaned;
    }),
  };
}

/**
 * Get a summary of export data for preview before import.
 */
export function getExportSummary(data: ExportData): ExportSummary {
  return {
    version: data.version,
    exportedAt: data.exportedAt,
    teacherCount: data.teachers?.length ?? 0,
    roomCount: data.rooms?.length ?? 0,
    classCount: data.classes?.length ?? 0,
    groupCount: data.groups?.length ?? 0,
    requirementCount: data.lessonRequirements?.length ?? 0,
    versionCount: data.scheduleVersions?.length ?? 0,
  };
}

/**
 * Export all data to JSON
 */
export async function exportToJson(activeVersion?: Version): Promise<string> {
  // Ensure the default settings record exists before the read-only transaction.
  await getSettings();
  return db.transaction('r', [db.teachers, db.rooms, db.classes, db.groups,
    db.lessonRequirements, db.lessonLists, db.versions, db.settings], async () => {
    const [data, versions, appSettings] = await Promise.all([
      getAllData(), db.versions.toArray(), db.settings.get('default'),
    ]);
    const exportData: ExportData = {
      version: CURRENT_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      ...data,
      scheduleVersions: prepareExportVersions(versions, data.lessonRequirements, activeVersion),
      settings: {
        gapExcludedClasses: appSettings?.gapExcludedClasses,
        customSubjects: appSettings?.customSubjects,
        selectedLessonListId: appSettings?.selectedLessonListId,
      },
    };
    return JSON.stringify(exportData, null, 2);
  });
}

export function prepareExportVersions(versions: Version[], requirements: LessonRequirement[], activeVersion?: Version): Version[] {
  const fullVersions: Version[] = [];
  for (const full of versions) {
      const cleanVersion = { ...full } as Version & { lessonListSnapshot?: unknown };
      delete cleanVersion.lessonListSnapshot;
      const version = activeVersion?.id === full.id ? { ...cleanVersion, ...activeVersion, createdAt: full.createdAt, isActiveTemplate: full.isActiveTemplate, comment: full.comment } : cleanVersion;
      const removedLessons = migrateLegacyLessonStatuses(
        requirementsForList(requirements, version.lessonListId),
        version.temporaryLessons ?? [],
        version.removedLessons ?? [],
        version.lessonStatuses,
        generateId,
      );
      fullVersions.push({ ...version, removedLessons, lessonStatuses: undefined });
  }
  if (activeVersion && !fullVersions.some(version => version.id === activeVersion.id)) {
    fullVersions.push({ ...activeVersion, lessonStatuses: undefined });
  }

  return fullVersions;
}

/**
 * Import validated export data into the database.
 * Caller is responsible for creating a backup first.
 */
export async function importFromJson(jsonString: string): Promise<void> {
  const data = parseExportData(jsonString);

  await db.transaction('rw', [
    db.teachers,
    db.rooms,
    db.classes,
    db.groups,
    db.lessonRequirements,
    db.lessonLists,
    db.versions,
    db.substitutions,
    db.settings,
  ], async () => {
    await db.teachers.clear();
    await db.rooms.clear();
    await db.classes.clear();
    await db.groups.clear();
    if (data.teachers.length) await db.teachers.bulkAdd(data.teachers);
    if (data.rooms.length) await db.rooms.bulkAdd(data.rooms);
    if (data.classes.length) await db.classes.bulkAdd(data.classes);
    if (data.groups.length) await db.groups.bulkAdd(data.groups);
    await db.lessonRequirements.clear();
    await db.lessonLists.clear();
    await db.lessonLists.bulkAdd(data.lessonLists);
    await db.lessonRequirements.bulkAdd(data.lessonRequirements);

    await db.versions.clear();
    await db.substitutions.clear();

    for (const version of data.scheduleVersions ?? []) {
      await db.versions.add(restoreVersionDates(version));
    }

    const activeTemplate = (data.scheduleVersions ?? []).find(v => v.isActiveTemplate);
    const currentSettings = await db.settings.get('default');
    await db.settings.put({
      ...currentSettings,
      id: 'default',
      daysPerWeek: currentSettings?.daysPerWeek ?? 5,
      lessonsPerDay: currentSettings?.lessonsPerDay ?? 8,
      activeTemplateId: activeTemplate?.id ?? null,
      selectedLessonListId: data.settings?.selectedLessonListId && data.lessonLists.some(list => list.id === data.settings?.selectedLessonListId)
        ? data.settings.selectedLessonListId
        : data.lessonLists[0]?.id ?? AUTUMN_LESSON_LIST_ID,
      gapExcludedClasses: data.settings?.gapExcludedClasses ?? currentSettings?.gapExcludedClasses,
      customSubjects: data.settings?.customSubjects ?? currentSettings?.customSubjects,
    });
  });
}

/** JSON serialization turns dates into strings; restore all persisted date fields. */
export function restoreVersionDates(version: Version): Version {
  return {
    ...version,
    createdAt: new Date(version.createdAt),
    mondayDate: version.mondayDate ? new Date(version.mondayDate) : undefined,
    substitutions: version.substitutions.map(sub => ({ ...sub, date: new Date(String(sub.date)) })),
  };
}

/**
 * Download JSON file.
 * In browser: triggers <a download> to the default downloads folder.
 * In Tauri desktop: opens a native "Save as" dialog so the user can choose destination.
 */
export type SaveJsonResult = 'saved' | 'cancelled' | 'download-started';

type JsonData = string | (() => Promise<string>);

type SavePickerWindow = Window & {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<FileSystemFileHandle>;
};

async function resolveJsonData(data: JsonData): Promise<string> {
  return typeof data === 'string' ? data : data();
}

export async function saveJsonFile(data: JsonData, defaultFilename: string): Promise<SaveJsonResult> {
  if ('__TAURI_INTERNALS__' in window) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const { writeTextFile } = await import('@tauri-apps/plugin-fs');
    const path = await save({
      defaultPath: defaultFilename,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (path) {
      await writeTextFile(path, await resolveJsonData(data));
      return 'saved';
    }
    return 'cancelled';
  }
  const picker = (window as SavePickerWindow).showSaveFilePicker;
  if (picker) {
    let handle: FileSystemFileHandle;
    try {
      // Open the picker before any asynchronous export work so the click's
      // transient user activation is still available to the browser.
      handle = await picker.call(window, {
        suggestedName: defaultFilename,
        types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }],
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
      throw error;
    }
    const writable = await handle.createWritable();
    try {
      await writable.write(await resolveJsonData(data));
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
    return 'saved';
  }
  downloadJson(await resolveJsonData(data), defaultFilename);
  // Browsers do not expose whether the user completed or cancelled the
  // download. Report only what the application can truthfully confirm.
  return 'download-started';
}

/** @deprecated Use saveJsonFile instead */
export function downloadJson(data: string, filename: string): void {
  const blob = new Blob([data], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Write a JSON string to a named file inside a FileSystem Access API directory handle.
 */
export async function saveJsonStringToFolder(
  data: string,
  filename: string,
  dirHandle: FileSystemDirectoryHandle,
): Promise<void> {
  const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(data);
  await writable.close();
}

// ============ Excel Template ============

/**
 * Generate and download an empty Excel template with the required sheets and column headers.
 */
export function downloadExcelTemplate(): void {
  const wb = XLSX.utils.book_new();

  const sheets: Array<{ name: string; headers: string[] }> = [
    {
      name: 'Учителя',
      headers: ['Фамилия И.О.', 'Предметы', 'Запреты', 'Кабинет', 'Телефон', 'Мессенджер'],
    },
    {
      name: 'Кабинеты',
      headers: ['Имя для составителя', 'Для расписания', 'Вместимость (детей)', 'Несколько классов (Число)'],
    },
    {
      name: 'Классы',
      headers: ['Класс', 'Число детей'],
    },
    {
      name: 'Классные занятия',
      headers: ['Класс', 'Предмет', 'Учитель', 'Занятий в неделю'],
    },
    {
      name: 'Групповые занятия',
      headers: ['Группа', 'Класс', 'Предмет', 'Учитель', 'Занятий в неделю', 'Параллельная группа'],
    },
  ];

  for (const { name, headers } of sheets) {
    const ws = XLSX.utils.aoa_to_sheet([headers]);
    XLSX.utils.book_append_sheet(wb, ws, name);
  }

  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'шаблон_данных.xlsx';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ============ Excel Import ============

/**
 * Parse bans string like "Вт: 1-8, Пт: 1-3"
 */
function parseBans(bansStr: string | undefined): DayBans {
  if (!bansStr || typeof bansStr !== 'string') return {};

  const bans: DayBans = {};
  const parts = bansStr.split(',').map(s => s.trim());

  for (const part of parts) {
    const match = part.match(/^(Пн|Вт|Ср|Чт|Пт):\s*(.+)$/);
    if (!match) continue;

    const day = match[1] as Day;
    const rangeStr = match[2];

    const lessons: LessonNumber[] = [];

    // Parse ranges like "1-8" or "1, 2, 3"
    const ranges = rangeStr.split(/[,\s]+/);
    for (const range of ranges) {
      if (range.includes('-')) {
        const [start, end] = range.split('-').map(Number);
        for (let i = start; i <= end; i++) {
          if (i >= 1 && i <= 8) {
            lessons.push(i as LessonNumber);
          }
        }
      } else {
        const num = Number(range);
        if (num >= 1 && num <= 8) {
          lessons.push(num as LessonNumber);
        }
      }
    }

    if (lessons.length > 0) {
      bans[day] = lessons;
    }
  }

  return bans;
}

// ── Typed Excel row interfaces ────────────────────────────────────────────────
// Property names match the expected column headers in data.xlsx.
// Using `unknown` values: XLSX may return string | number | boolean | null.

interface TeacherRow {
  'Фамилия И.О.'?: unknown;
  'ФИО'?: unknown;
  'Имя'?: unknown;
  'Запреты'?: unknown;
  'Предметы'?: unknown;
  'Телефон'?: unknown;
  'Кабинет'?: unknown;
  'Мессенджер'?: unknown;
}

interface RoomRow {
  'Имя для составителя'?: unknown;
  'Название'?: unknown;
  'Кабинет'?: unknown;
  'Для расписания'?: unknown;
  'Короткое'?: unknown;
  'Код'?: unknown;             // alias used by "Данные → Копировать"
  'Вместимость (детей)'?: unknown;
  'Вместимость'?: unknown;
  'Несколько классов (Число)'?: unknown;
  'Несколько классов'?: unknown;
  'Мультикласс'?: unknown;    // alias used by "Данные → Копировать"
}

interface ClassRow {
  'Класс'?: unknown;
  'Название'?: unknown;
  'Число детей'?: unknown;
  'Количество'?: unknown;
}

interface LessonRow {
  'Класс'?: unknown;
  'Класс/Группа'?: unknown;   // alias used by "Данные → Копировать"
  'Предмет'?: unknown;
  'Учитель'?: unknown;
  'Занятий в неделю'?: unknown;
  'Кол-во в неделю'?: unknown;
  'Часов в неделю'?: unknown; // alias used by "Данные → Копировать"
  'Количество'?: unknown;
}

interface GroupLessonRow extends LessonRow {
  'Группа'?: unknown;
  'Параллельная группа'?: unknown;
  'Второй учитель'?: unknown;
  'Класс группы'?: unknown;
}

/**
 * Parse Excel workbook and extract data
 * Separated for testability - can be called with a workbook directly
 */
export function parseExcelWorkbook(workbook: XLSX.WorkBook): {
  teachers: Teacher[];
  rooms: Room[];
  classes: SchoolClass[];
  groups: Group[];
  lessonRequirements: LessonRequirement[];
} {

  const teachers: Teacher[] = [];
  const rooms: Room[] = [];
  const classes: SchoolClass[] = [];
  const groups: Group[] = [];
  const lessonRequirements: LessonRequirement[] = [];

  // Parse Teachers sheet (Учителя)
  const teachersSheet = workbook.Sheets['Учителя'];
  if (teachersSheet) {
    const data = XLSX.utils.sheet_to_json<TeacherRow>(teachersSheet);
    const seenTeacherNames = new Set<string>();
    for (const row of data) {
      const name = String(row['Фамилия И.О.'] ?? row['ФИО'] ?? row['Имя'] ?? '').trim().normalize('NFC');
      if (!name) continue;
      if (seenTeacherNames.has(name)) continue; // skip duplicate names
      seenTeacherNames.add(name);

      teachers.push({
        id: `teacher-${teachers.length + 1}`,
        name,
        bans: parseBans(String(row['Запреты'] ?? '')),
        subjects: String(row['Предметы'] ?? '')
          .split(',')
          .map(s => s.trim())
          .filter(Boolean),
        phone: row['Телефон'] ? String(row['Телефон']) : undefined,
        messenger: row['Мессенджер'] ? String(row['Мессенджер']).trim() : undefined,
        defaultRoom: row['Кабинет'] ? String(row['Кабинет']).trim() : undefined,
      });
    }
  }

  // Parse Rooms sheet (Кабинеты)
  const roomsSheet = workbook.Sheets['Кабинеты'];
  if (roomsSheet) {
    const data = XLSX.utils.sheet_to_json<RoomRow>(roomsSheet);
    const seenShortNames = new Set<string>();
    for (const row of data) {
      const fullName = String(
        row['Имя для составителя'] ?? row['Название'] ?? row['Кабинет'] ?? ''
      ).trim();
      if (!fullName) continue;

      const rawShortName = row['Для расписания'] ?? row['Короткое'] ?? row['Код'];
      const shortName = rawShortName
        ? String(rawShortName).trim()
        : (inferRoomShortName(fullName) ?? `-${fullName}-`);
      if (seenShortNames.has(shortName)) continue; // skip duplicate shortNames
      seenShortNames.add(shortName);

      const capacity = row['Вместимость (детей)'] ?? row['Вместимость'];
      const multiClass = row['Несколько классов (Число)'] ?? row['Несколько классов'] ?? row['Мультикласс'];

      rooms.push({
        id: `room-${rooms.length + 1}`,
        fullName,
        shortName,
        capacity: capacity ? Number(capacity) : undefined,
        multiClass: multiClass ? Number(multiClass) : undefined,
      });
    }
  }

  // Resolve teacher defaultRoom: match raw name against room shortName or fullName
  if (rooms.length > 0) {
    const roomByShort = new Map(rooms.map(r => [r.shortName.toLowerCase(), r.shortName]));
    const roomByFull = new Map(rooms.map(r => [r.fullName.toLowerCase(), r.shortName]));
    for (const teacher of teachers) {
      if (teacher.defaultRoom) {
        const raw = teacher.defaultRoom.toLowerCase();
        teacher.defaultRoom = roomByShort.get(raw) ?? roomByFull.get(raw) ?? teacher.defaultRoom;
      }
    }
  }

  // Parse Classes sheet (Классы)
  const classesSheet = workbook.Sheets['Классы'];
  if (classesSheet) {
    const data = XLSX.utils.sheet_to_json<ClassRow>(classesSheet);
    const seenClassNames = new Set<string>();
    for (const row of data) {
      const name = String(row['Класс'] ?? row['Название'] ?? '').trim();
      if (!name) continue;
      if (seenClassNames.has(name)) continue; // skip duplicate class names
      seenClassNames.add(name);

      const studentCount = row['Число детей'] ?? row['Количество'];

      classes.push({
        id: `class-${classes.length + 1}`,
        name,
        studentCount: studentCount ? Number(studentCount) : undefined,
      });
    }
  }

  // Parse Class Lessons sheet (Классные занятия / Список занятий)
  const classLessonsSheet =
    workbook.Sheets['Классные занятия'] ??
    workbook.Sheets['Список занятий'] ??
    workbook.Sheets['Занятия (классы)'];
  if (classLessonsSheet) {
    const data = XLSX.utils.sheet_to_json<LessonRow>(classLessonsSheet);
    for (const row of data) {
      const className = String(row['Класс'] ?? row['Класс/Группа'] ?? '').trim();
      const subject = String(row['Предмет'] ?? '').trim();
      const teacher = String(row['Учитель'] ?? '').trim().normalize('NFC');
      const count = Number(
        row['Занятий в неделю'] ??
        row['Кол-во в неделю'] ??
        row['Часов в неделю'] ??
        row['Количество'] ??
        0
      );

      if (!className || !subject || !teacher || count <= 0) continue;

      lessonRequirements.push({
        id: `req-${lessonRequirements.length + 1}`,
        type: 'class',
        classOrGroup: className,
        subject,
        teacher,
        countPerWeek: count,
      });
    }
  }

  // Parse Group Lessons sheet (Групповые занятия)
  const groupLessonsSheet =
    workbook.Sheets['Групповые занятия'] ??
    workbook.Sheets['Занятия (группы)'];
  if (groupLessonsSheet) {
    const data = XLSX.utils.sheet_to_json<GroupLessonRow>(groupLessonsSheet);
    for (const row of data) {
      const groupName = String(row['Группа'] ?? '').trim();
      const subject = String(row['Предмет'] ?? '').trim();
      const teacher = String(row['Учитель'] ?? '').trim().normalize('NFC');
      const count = Number(
        row['Занятий в неделю'] ??
        row['Кол-во в неделю'] ??
        row['Количество'] ??
        0
      );
      const parallelGroup = String(row['Параллельная группа'] ?? '').trim();
      const className = String(row['Класс'] ?? '').trim();

      if (!groupName || !subject || !teacher || count <= 0) continue;

      // Extract index from group name (e.g., "10а(д)" -> "(д)")
      const indexMatch = groupName.match(/\(([^)]+)\)$/);
      const index = indexMatch ? indexMatch[0] : '';

      // Add group if not exists
      const existingGroup = groups.find(g => g.name === groupName);
      if (!existingGroup && className) {
        groups.push({
          id: `group-${groups.length + 1}`,
          name: groupName,
          className,
          index,
          parallelGroup: parallelGroup || undefined,
        });
      }

      lessonRequirements.push({
        id: `req-${lessonRequirements.length + 1}`,
        type: 'group',
        classOrGroup: groupName,
        subject,
        teacher,
        countPerWeek: count,
        parallelGroup: parallelGroup || undefined,
        className,
      });
    }
  }

  // Auto-add classes referenced by lesson requirements but missing from Классы sheet
  const classNames = new Set(classes.map(c => c.name));
  for (const req of lessonRequirements) {
    const className = getRequirementClassName(req);
    if (className && !classNames.has(className)) {
      classNames.add(className);
      classes.push({
        id: `class-${classes.length + 1}`,
        name: className,
      });
    }
  }

  // Auto-generate teacher list from lesson requirements when Учителя sheet is absent or empty.
  // Collects unique teacher names and their subjects; bans and contact info left empty.
  if (teachers.length === 0 && lessonRequirements.length > 0) {
    const teacherSubjects = new Map<string, Set<string>>();
    for (const req of lessonRequirements) {
      if (req.teacher) {
        if (!teacherSubjects.has(req.teacher)) teacherSubjects.set(req.teacher, new Set());
        teacherSubjects.get(req.teacher)!.add(req.subject);
      }
    }
    let idx = 1;
    for (const [name, subjects] of teacherSubjects) {
      teachers.push({
        id: `teacher-${idx++}`,
        name,
        bans: {},
        subjects: [...subjects],
      });
    }
  }

  return { teachers, rooms, classes, groups, lessonRequirements };
}

/**
 * Parse Excel file and extract data
 */
export async function parseExcelFile(file: File): Promise<{
  teachers: Teacher[];
  rooms: Room[];
  classes: SchoolClass[];
  groups: Group[];
  lessonRequirements: LessonRequirement[];
}> {
  const arrayBuffer = await file.arrayBuffer();
  const workbook = XLSX.read(arrayBuffer, { type: 'array' });
  return parseExcelWorkbook(workbook);
}

interface LessonImportData {
  teachers: Teacher[];
  classes: SchoolClass[];
  groups: Group[];
  lessonRequirements: LessonRequirement[];
}

function requirementKey(requirement: LessonRequirement): string {
  return [
    requirement.type,
    requirement.classOrGroup,
    requirement.subject,
    requirement.teacher,
    requirement.teacher2 ?? '',
    requirement.parallelGroup ?? '',
    requirement.className ?? '',
  ].join('\u0000');
}

export function mergeLessonImportData(
  current: LessonImportData,
  imported: LessonImportData
): LessonImportData {
  const importedSubjectsByTeacher = new Map<string, Set<string>>();
  for (const requirement of imported.lessonRequirements) {
    if (!importedSubjectsByTeacher.has(requirement.teacher)) {
      importedSubjectsByTeacher.set(requirement.teacher, new Set());
    }
    importedSubjectsByTeacher.get(requirement.teacher)!.add(requirement.subject);
  }

  const teachers = current.teachers.map(teacher => ({
    ...teacher,
    subjects: Array.from(new Set([
      ...teacher.subjects,
      ...(importedSubjectsByTeacher.get(teacher.name) ?? []),
    ])),
  }));
  const teacherNames = new Set(teachers.map(teacher => teacher.name));
  for (const [name, subjects] of importedSubjectsByTeacher) {
    if (teacherNames.has(name)) continue;
    teachers.push({
      id: generateId('teacher'),
      name,
      bans: {},
      subjects: Array.from(subjects),
    });
  }

  const classes = [...current.classes];
  const classNames = new Set(classes.map(schoolClass => schoolClass.name));
  for (const schoolClass of imported.classes) {
    if (classNames.has(schoolClass.name)) continue;
    classNames.add(schoolClass.name);
    classes.push({
      id: generateId('class'),
      name: schoolClass.name,
    });
  }

  const currentGroupsByName = new Map(current.groups.map(group => [group.name, group]));
  const groups = imported.groups.map(group => ({
    ...group,
    id: currentGroupsByName.get(group.name)?.id ?? generateId('group'),
  }));

  const currentRequirementsByKey = new Map<string, LessonRequirement[]>();
  for (const requirement of current.lessonRequirements) {
    const key = requirementKey(requirement);
    const matches = currentRequirementsByKey.get(key) ?? [];
    matches.push(requirement);
    currentRequirementsByKey.set(key, matches);
  }
  const lessonRequirements = imported.lessonRequirements.map(requirement => {
    const matches = currentRequirementsByKey.get(requirementKey(requirement));
    const existing = matches?.shift();
    return {
      ...requirement,
      id: existing?.id ?? generateId('req'),
      originRequirementId: existing?.originRequirementId ?? requirement.originRequirementId,
    };
  });

  return { teachers, classes, groups, lessonRequirements };
}

/**
 * Import data from Excel file
 */
export async function importFromExcel(file: File): Promise<void> {
  if (await db.lessonLists.count() > 1) {
    throw new Error('В базе несколько списков занятий. Используйте «Загрузить список занятий» для выбранного списка.');
  }
  const data = await parseExcelFile(file);
  const selectedLessonListId = (await getSettings()).selectedLessonListId ?? AUTUMN_LESSON_LIST_ID;
  await replaceAllData({ ...data, lessonRequirements: data.lessonRequirements.map(req => ({ ...req, lessonListId: selectedLessonListId })) });
}

export async function importLessonListsFromExcel(file: File): Promise<void> {
  const imported = await parseExcelFile(file);
  if (imported.lessonRequirements.length === 0) {
    throw new Error('В файле не найдены списки занятий.');
  }

  const current = await getAllData();
  const selectedLessonListId = (await getSettings()).selectedLessonListId ?? AUTUMN_LESSON_LIST_ID;
  const merged = mergeLessonImportData({
    ...current,
    lessonRequirements: requirementsForList(current.lessonRequirements, selectedLessonListId),
  }, imported);
  const otherRequirements = current.lessonRequirements.filter(req => req.lessonListId !== selectedLessonListId);
  const mergedGroups = [...current.groups];
  for (const group of merged.groups) {
    if (!mergedGroups.some(existing => existing.name === group.name)) mergedGroups.push(group);
  }

  await db.transaction(
    'rw',
    [db.teachers, db.classes, db.groups, db.lessonRequirements],
    async () => {
      await db.teachers.clear();
      await db.teachers.bulkAdd(merged.teachers);
      await db.classes.clear();
      await db.classes.bulkAdd(merged.classes);
      await db.groups.clear();
      await db.groups.bulkAdd(mergedGroups);
      await db.lessonRequirements.clear();
      await db.lessonRequirements.bulkAdd([
        ...otherRequirements,
        ...merged.lessonRequirements.map(req => ({ ...req, lessonListId: selectedLessonListId })),
      ]);
    }
  );
}

// ============ File Picker Helpers ============

/**
 * Open file picker for JSON import
 */
export function pickJsonFile(): Promise<File | null> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.style.display = 'none';
    document.body.appendChild(input);

    input.onchange = () => {
      const file = input.files?.[0] ?? null;
      document.body.removeChild(input);
      resolve(file);
    };

    input.oncancel = () => {
      document.body.removeChild(input);
      resolve(null);
    };

    input.click();
  });
}

/**
 * Open file picker for Excel import
 */
export function pickExcelFile(): Promise<File | null> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.xlsx,.xls';
    input.style.display = 'none';
    document.body.appendChild(input);

    input.onchange = () => {
      const file = input.files?.[0] ?? null;
      document.body.removeChild(input);
      resolve(file);
    };

    // Handle cancel (input loses focus without selecting)
    input.oncancel = () => {
      document.body.removeChild(input);
      resolve(null);
    };

    input.click();
  });
}
