/**
 * Version management operations
 * CRUD for schedule versions (Technical, Template, Weekly)
 */

import { db, updateSettings } from './database';
import type { Version, VersionType, VersionListItem, Schedule, Substitution, LessonRequirement, LessonStatus, RemovedLesson, SickLeave } from '@/types';
import { generateId } from '@/utils/generateId';
import { forEachSlot } from '@/logic/traversal';
import { migrateLegacyLessonStatuses } from '@/logic/weeklyLessonState';
import { AUTUMN_LESSON_LIST_ID, requirementsForList, remapScheduleForLessonList, matchingRequirementInList } from '@/logic/lessonLists';

/**
 * Create a new version
 */
export async function createVersion(params: {
  name: string;
  type: VersionType;
  schedule: Schedule;
  substitutions?: Substitution[];
  temporaryLessons?: LessonRequirement[];
  lessonStatuses?: Record<string, LessonStatus>;
  removedLessons?: RemovedLesson[];
  sickLeaves?: SickLeave[];
  acknowledgedConflictKeys?: string[];
  comment?: string;
  mondayDate?: Date;
  baseTemplateId?: string;
  daysPerWeek?: number;
  lessonListId?: string;
}): Promise<Version> {
  const version: Version = {
    id: generateId(),
    name: params.name,
    type: params.type,
    createdAt: new Date(),
    schedule: params.schedule,
    substitutions: params.substitutions ?? [],
    temporaryLessons: params.temporaryLessons ?? [],
    lessonStatuses: params.lessonStatuses,
    removedLessons: params.removedLessons ?? [],
    sickLeaves: params.sickLeaves ?? [],
    acknowledgedConflictKeys: params.acknowledgedConflictKeys,
    comment: params.comment,
    mondayDate: params.mondayDate,
    isActiveTemplate: false,
    baseTemplateId: params.baseTemplateId,
    daysPerWeek: params.daysPerWeek,
    lessonListId: params.lessonListId ?? AUTUMN_LESSON_LIST_ID,
  };

  await db.versions.add(version);
  return version;
}

/**
 * Get a version by ID
 */
export async function getVersion(id: string): Promise<Version | undefined> {
  return db.versions.get(id);
}

/**
 * Get all versions of a specific type
 */
export async function getVersionsByType(type: VersionType): Promise<VersionListItem[]> {
  const versions = await db.versions
    .where('type')
    .equals(type)
    .reverse()
    .sortBy('createdAt');

  return versions.map(v => ({
    id: v.id,
    name: v.name,
    type: v.type,
    createdAt: v.createdAt,
    comment: v.comment,
    mondayDate: v.mondayDate,
    isActiveTemplate: v.isActiveTemplate,
    baseTemplateId: v.baseTemplateId,
    lessonListId: v.lessonListId,
  }));
}

/**
 * Get all versions (for listing)
 */
export async function getAllVersions(): Promise<VersionListItem[]> {
  const versions = await db.versions.reverse().sortBy('createdAt');

  return versions.map(v => ({
    id: v.id,
    name: v.name,
    type: v.type,
    createdAt: v.createdAt,
    comment: v.comment,
    mondayDate: v.mondayDate,
    isActiveTemplate: v.isActiveTemplate,
    baseTemplateId: v.baseTemplateId,
    lessonListId: v.lessonListId,
  }));
}

export async function findVersionsUsingSubject(subject: string): Promise<VersionListItem[]> {
  const versions = await db.versions.toArray();
  const matching: VersionListItem[] = [];

  for (const version of versions) {
    let found = version.temporaryLessons?.some(lesson => lesson.subject === subject) ?? false;
    if (!found) {
      forEachSlot(version.schedule, (_className, _day, _lessonNum, lessons) => {
        if (found) return;
        found = lessons.some(lesson => lesson.subject === subject);
      });
    }
    if (found) {
      matching.push({
        id: version.id,
        name: version.name,
        type: version.type,
        createdAt: version.createdAt,
        comment: version.comment,
        mondayDate: version.mondayDate,
        isActiveTemplate: version.isActiveTemplate,
        baseTemplateId: version.baseTemplateId,
        lessonListId: version.lessonListId,
      });
    }
  }

  return matching;
}

/**
 * Update a version's schedule
 */
export async function updateVersionSchedule(
  id: string,
  schedule: Schedule,
  substitutions?: Substitution[],
  temporaryLessons?: LessonRequirement[],
  lessonStatuses?: Record<string, LessonStatus>,
  acknowledgedConflictKeys?: string[],
  removedLessons?: RemovedLesson[],
  sickLeaves?: SickLeave[],
): Promise<void> {
  const updates: Partial<Version> = { schedule };
  if (substitutions !== undefined) {
    updates.substitutions = substitutions;
  }
  if (temporaryLessons !== undefined) {
    updates.temporaryLessons = temporaryLessons;
  }
  if (lessonStatuses !== undefined) {
    updates.lessonStatuses = lessonStatuses;
  }
  if (acknowledgedConflictKeys !== undefined) {
    updates.acknowledgedConflictKeys = acknowledgedConflictKeys;
  }
  if (removedLessons !== undefined) {
    updates.removedLessons = removedLessons;
  }
  if (sickLeaves !== undefined) {
    updates.sickLeaves = sickLeaves;
  }
  await db.versions.update(id, updates);
}

/**
 * Update a version's metadata (name, comment)
 */
export async function updateVersionMetadata(
  id: string,
  updates: { name?: string; comment?: string }
): Promise<void> {
  await db.versions.update(id, updates);
}

/** Persist the editor snapshot and its name as one IndexedDB record update. */
export async function saveVersionSnapshot(id: string, snapshot: Pick<Version,
  'name' | 'schedule' | 'substitutions' | 'temporaryLessons' | 'lessonStatuses' |
  'acknowledgedConflictKeys' | 'removedLessons' | 'sickLeaves'
>): Promise<void> {
  const updated = await db.versions.update(id, snapshot);
  if (!updated) throw new Error(`Version not found: ${id}`);
}

/**
 * Delete a version
 */
export async function deleteVersion(id: string): Promise<void> {
  // If this was the active template, clear the setting
  const version = await db.versions.get(id);
  if (version?.isActiveTemplate) {
    await updateSettings({ activeTemplateId: null });
  }

  await db.versions.delete(id);
}

/**
 * Set a template as active (only one can be active)
 */
export async function setActiveTemplate(id: string): Promise<void> {
  await db.transaction('rw', db.versions, db.settings, async () => {
    // Clear any existing active template
    const activeTemplates = await db.versions
      .filter(v => v.isActiveTemplate === true)
      .toArray();

    for (const template of activeTemplates) {
      await db.versions.update(template.id, { isActiveTemplate: false });
    }

    // Set new active template
    await db.versions.update(id, { isActiveTemplate: true });
    await updateSettings({ activeTemplateId: id });
  });
}

/**
 * Get the active template
 */
export async function getActiveTemplate(): Promise<Version | undefined> {
  const templates = await db.versions
    .filter(v => v.isActiveTemplate === true)
    .toArray();

  return templates[0];
}

/**
 * Clear active template
 */
export async function clearActiveTemplate(): Promise<void> {
  await db.transaction('rw', db.versions, db.settings, async () => {
    const activeTemplates = await db.versions
      .filter(v => v.isActiveTemplate === true)
      .toArray();

    for (const template of activeTemplates) {
      await db.versions.update(template.id, { isActiveTemplate: false });
    }

    await updateSettings({ activeTemplateId: null });
  });
}

/**
 * Duplicate a version with new name and optionally different type
 */
export async function duplicateVersion(
  sourceId: string,
  newName: string,
  newType?: VersionType,
  mondayDate?: Date,
  baseTemplateId?: string,
  daysPerWeek?: number,
  targetLessonListId?: string,
): Promise<Version> {
  const source = await db.versions.get(sourceId);
  if (!source) {
    throw new Error(`Version not found: ${sourceId}`);
  }

  const targetType = newType ?? source.type;
  const allRequirements = await db.lessonRequirements.toArray();
  const sourceListId = source.lessonListId ?? AUTUMN_LESSON_LIST_ID;
  const destinationListId = targetLessonListId ?? sourceListId;
  const requirements = requirementsForList(allRequirements, sourceListId);
  const targetRequirements = requirementsForList(allRequirements, destinationListId);
  const removedLessons = targetType === 'weekly' ? migrateLegacyLessonStatuses(
    requirements, source.temporaryLessons ?? [], source.removedLessons ?? [], source.lessonStatuses, generateId,
  ).flatMap(item => {
    if (destinationListId === sourceListId) return [{ ...item, requirement: { ...item.requirement }, lesson: { ...item.lesson } }];
    const sourceRequirement = requirements.find(req => req.id === item.requirement.id);
    if (!sourceRequirement) {
      // Version-local temporary lessons are independent of the named list.
      return source.temporaryLessons?.some(req => req.id === item.requirement.id)
        ? [{ ...item, requirement: { ...item.requirement }, lesson: { ...item.lesson } }]
        : [];
    }
    const match = matchingRequirementInList(sourceRequirement, targetRequirements);
    return match ? [{ ...item, requirement: { ...match }, lesson: { ...item.lesson, requirementId: match.id } }] : [];
  }) : [];
  const templateId = targetType === 'weekly' && destinationListId === sourceListId
    ? source.type === 'template' ? sourceId : baseTemplateId ?? source.baseTemplateId
    : undefined;

  return createVersion({
    name: newName,
    type: targetType,
    schedule: destinationListId === sourceListId
      ? JSON.parse(JSON.stringify(source.schedule))
      : remapScheduleForLessonList(source.schedule, requirements, targetRequirements),
    substitutions: targetType === 'weekly' && destinationListId === sourceListId &&
      (!mondayDate || mondayDate.getTime() === source.mondayDate?.getTime())
      ? source.substitutions.map(s => ({ ...s })) : [],
    temporaryLessons: source.temporaryLessons?.map(l => ({ ...l })),
    removedLessons,
    sickLeaves: targetType === 'weekly' ? source.sickLeaves?.map(item => ({ ...item })) : [],
    acknowledgedConflictKeys: source.acknowledgedConflictKeys?.slice(),
    comment: source.comment,
    mondayDate: targetType === 'weekly' ? mondayDate ?? source.mondayDate : undefined,
    baseTemplateId: templateId,
    daysPerWeek: targetType === 'weekly' ? daysPerWeek ?? source.daysPerWeek : source.type === 'weekly' ? undefined : source.daysPerWeek,
    lessonListId: destinationListId,
  });
}
