import type { Group, LessonList, LessonRequirement, Room, SchoolClass, Teacher, Version, Schedule } from '@/types';
import type { ExportData } from './import-export';
import { db } from './database';
import { getAllData } from './data';
import { generateId } from '@/utils/generateId';

export interface SelectiveTransferPlan {
  lessonLists: LessonList[];
  lessonRequirements: LessonRequirement[];
  versions: Version[];
  teachers: Teacher[];
  rooms: Room[];
  classes: SchoolClass[];
  groups: Group[];
  conflicts: string[];
  warnings: string[];
}

function remapSchedule(schedule: Schedule, ids: Map<string, string>): Schedule {
  const clone = structuredClone(schedule);
  for (const classSchedule of Object.values(clone)) {
    for (const day of Object.values(classSchedule)) {
      if (!day) continue;
      for (const slot of Object.values(day)) {
        if (!slot) continue;
        for (const lesson of slot.lessons) lesson.requirementId = ids.get(lesson.requirementId) ?? lesson.requirementId;
      }
    }
  }
  return clone;
}

function newName(name: string, existing: Set<string>): string {
  let candidate = name;
  let number = 1;
  while (existing.has(candidate)) candidate = `${name} (перенос ${number++})`;
  existing.add(candidate);
  return candidate;
}

/** Build a previewable transfer. All imported IDs are replaced so source IDs cannot overwrite local data. */
export function planSelectiveTransfer(
  source: ExportData,
  current: Pick<ExportData, 'teachers' | 'rooms' | 'classes' | 'groups' | 'lessonLists'>,
  selectedListIds: string[],
  selectedVersionIds: string[],
  nextId: (prefix: string) => string = generateId,
): SelectiveTransferPlan {
  const selectedLists = new Set(selectedListIds);
  const selectedVersions = new Set(selectedVersionIds);
  const listIdMap = new Map<string, string>();
  const names = new Set(current.lessonLists.map(list => list.name));
  const lessonLists = source.lessonLists.filter(list => selectedLists.has(list.id)).map(list => {
    const id = nextId('lesson-list');
    listIdMap.set(list.id, id);
    return { id, name: newName(list.name, names) };
  });
  const requirementIdMap = new Map<string, string>();
  const lessonRequirements = source.lessonRequirements.filter(req => selectedLists.has(req.lessonListId ?? '')).map(req => {
    const id = nextId('req');
    requirementIdMap.set(req.id, id);
    return { ...req, id, lessonListId: listIdMap.get(req.lessonListId!)! };
  });
  for (const requirement of lessonRequirements) {
    if (requirement.originRequirementId) {
      requirement.originRequirementId = requirementIdMap.get(requirement.originRequirementId) ?? undefined;
    }
  }
  const versionIdMap = new Map<string, string>();
  const sourceVersions = source.scheduleVersions.filter(v => selectedVersions.has(v.id) && selectedLists.has(v.lessonListId ?? ''));
  for (const version of sourceVersions) versionIdMap.set(version.id, nextId('version'));
  const sourceVersionById = new Map(sourceVersions.map(version => [version.id, version]));
  const transferredBaseTemplateId = (version: Version): string | undefined => {
    const base = version.baseTemplateId ? sourceVersionById.get(version.baseTemplateId) : undefined;
    return base?.type === 'template' && base.lessonListId === version.lessonListId
      ? versionIdMap.get(base.id)
      : undefined;
  };
  const warnings: string[] = [];
  const versions = sourceVersions.map(version => ({
    ...version,
    id: versionIdMap.get(version.id)!,
    name: version.name,
    createdAt: new Date(),
    mondayDate: version.mondayDate ? new Date(version.mondayDate) : undefined,
    lessonListId: listIdMap.get(version.lessonListId!)!,
    isActiveTemplate: false,
    baseTemplateId: transferredBaseTemplateId(version),
    schedule: remapSchedule(version.schedule, requirementIdMap),
    temporaryLessons: version.temporaryLessons?.map(req => ({ ...req })),
    removedLessons: version.removedLessons?.map(item => ({
      ...item,
      requirement: { ...item.requirement, id: requirementIdMap.get(item.requirement.id) ?? item.requirement.id,
        lessonListId: listIdMap.get(item.requirement.lessonListId ?? '') ?? item.requirement.lessonListId },
      lesson: { ...item.lesson, requirementId: requirementIdMap.get(item.lesson.requirementId) ?? item.lesson.requirementId },
    })),
  }));
  for (const version of sourceVersions) {
    if (version.type === 'weekly' && version.baseTemplateId && !transferredBaseTemplateId(version)) {
      warnings.push(`${version.name}: исходный шаблон не будет перенесён; сравнение изменений с шаблоном будет недоступно.`);
    }
  }

  const conflicts: string[] = [];
  function missingByName<T extends { id: string }>(items: T[], local: T[], key: (item: T) => string, kind: string, prefix: string): T[] {
    const currentByKey = new Map(local.map(item => [key(item), item]));
    return items.flatMap(item => {
      const existing = currentByKey.get(key(item));
      if (existing) {
        const withoutId = (value: T) => Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'id'));
        if (JSON.stringify(withoutId(existing)) !== JSON.stringify(withoutId(item))) conflicts.push(`${kind}: ${key(item)}`);
        return [];
      }
      return [{ ...item, id: nextId(prefix) }];
    });
  }
  return {
    lessonLists, lessonRequirements, versions, conflicts, warnings,
    teachers: missingByName(source.teachers, current.teachers, item => item.name, 'Учитель', 'teacher'),
    rooms: missingByName(source.rooms, current.rooms, item => item.shortName, 'Кабинет', 'room'),
    classes: missingByName(source.classes, current.classes, item => item.name, 'Класс', 'class'),
    groups: missingByName(source.groups, current.groups, item => item.name, 'Группа', 'group'),
  };
}

export async function previewSelectiveTransfer(source: ExportData, selectedListIds: string[], selectedVersionIds: string[]): Promise<SelectiveTransferPlan> {
  return planSelectiveTransfer(source, await getAllData(), selectedListIds, selectedVersionIds);
}

export async function applySelectiveTransfer(plan: SelectiveTransferPlan): Promise<void> {
  await db.transaction('rw', [db.teachers, db.rooms, db.classes, db.groups, db.lessonLists, db.lessonRequirements, db.versions], async () => {
    if (plan.teachers.length) await db.teachers.bulkAdd(plan.teachers);
    if (plan.rooms.length) await db.rooms.bulkAdd(plan.rooms);
    if (plan.classes.length) await db.classes.bulkAdd(plan.classes);
    if (plan.groups.length) await db.groups.bulkAdd(plan.groups);
    if (plan.lessonLists.length) await db.lessonLists.bulkAdd(plan.lessonLists);
    if (plan.lessonRequirements.length) await db.lessonRequirements.bulkAdd(plan.lessonRequirements);
    if (plan.versions.length) await db.versions.bulkAdd(plan.versions);
  });
}
