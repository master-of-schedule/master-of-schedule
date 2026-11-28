/**
 * AddTemporaryLessonModal - Modal for adding temporary extra lessons to a version
 */

import { useState, useMemo, useCallback } from 'react';
import type { LessonRequirement } from '@/types';
import { useDataStore, useScheduleStore } from '@/stores';
import { useActiveRequirements } from '@/hooks/useActiveRequirements';
import { generateId } from '@/utils/generateId';

type CompensationType = 'none' | 'budget' | 'union';
import { Modal } from '@/components/common/Modal';
import { FormField } from '@/components/common/FormField';
import { formStyles } from '@/components/common/formStyles';
import { FormActions } from '@/components/common/FormActions';
import { DatalistInput } from '@/components/common/DatalistInput';
import { Button } from '@/components/common/Button';
import { requirementsHaveSameIdentity } from '@/logic';

interface AddTemporaryLessonModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentClass: string;
  /** Pre-fill teacher field (e.g. when opening from partner flow) */
  initialTeacher?: string;
  /** Pre-fill subject field (e.g. when opening from partner flow) */
  initialSubject?: string;
  /** Existing per-version requirement to edit in place. */
  initialLesson?: LessonRequirement;
  /** Return a validated draft without adding it to the store. */
  deferCommit?: boolean;
  /** Called with the created requirement right before closing (partner merge flow) */
  onSaved?: (lesson: LessonRequirement) => void;
}


type ConfirmState =
  | { type: 'duplicate'; message: string }
  | { type: 'newSubject'; message: string; subjectToAdd: string }
  | { type: 'missingCompensation'; message: string }
  | null;

export function AddTemporaryLessonModal({
  isOpen,
  onClose,
  currentClass,
  initialTeacher,
  initialSubject,
  initialLesson,
  deferCommit,
  onSaved,
}: AddTemporaryLessonModalProps) {
  if (!isOpen) return null;

  return (
    <AddTemporaryLessonModalContent
      onClose={onClose}
      currentClass={currentClass}
      initialTeacher={initialTeacher}
      initialSubject={initialSubject}
      initialLesson={initialLesson}
      deferCommit={deferCommit}
      onSaved={onSaved}
    />
  );
}

function AddTemporaryLessonModalContent({
  onClose,
  currentClass,
  initialTeacher,
  initialSubject,
  initialLesson,
  deferCommit,
  onSaved,
}: Omit<AddTemporaryLessonModalProps, 'isOpen'>) {
  const teachers = useDataStore((state) => state.teachers);
  const classes = useDataStore((state) => state.classes);
  const lessonRequirements = useActiveRequirements();
  const groups = useDataStore((state) => state.groups);
  const customSubjects = useDataStore((state) => state.customSubjects);
  const addCustomSubject = useDataStore((state) => state.addCustomSubject);
  const addTemporaryLesson = useScheduleStore((state) => state.addTemporaryLesson);
  const updateTemporaryLesson = useScheduleStore((state) => state.updateTemporaryLesson);
  const temporaryLessons = useScheduleStore((state) => state.temporaryLessons);
  const versionType = useScheduleStore((state) => state.versionType);

  const initialGroupSuffix = initialLesson?.type === 'group'
    ? initialLesson.classOrGroup.replace(`${initialLesson.className ?? currentClass} (`, '').replace(/\)$/, '')
    : '';
  const [teacher, setTeacher] = useState(initialLesson?.teacher ?? initialTeacher ?? '');
  const [teacher2, setTeacher2] = useState(initialLesson?.teacher2 ?? '');
  const [className, setClassName] = useState(initialLesson?.className ?? initialLesson?.classOrGroup ?? currentClass);
  const [subject, setSubject] = useState(initialLesson?.subject ?? initialSubject ?? '');
  const [count, setCount] = useState(initialLesson?.countPerWeek ?? 1);
  const [groupSuffix, setGroupSuffix] = useState(initialGroupSuffix);
  const [compensationType, setCompensationType] = useState<CompensationType>(initialLesson?.compensationType ?? 'none');
  const [confirmState, setConfirmState] = useState<ConfirmState>(null);

  // Build sorted teacher names for datalist
  const teacherNames = useMemo(
    () => Object.values(teachers).map(t => t.name).sort((a, b) => a.localeCompare(b, 'ru')),
    [teachers]
  );
  const teacherNameSet = useMemo(() => new Set(teacherNames), [teacherNames]);

  // Build unique subjects from existing requirements + custom subjects
  const existingSubjects = useMemo(() => {
    const subjects = new Set<string>();
    for (const req of lessonRequirements) {
      subjects.add(req.subject);
    }
    for (const s of customSubjects) {
      subjects.add(s);
    }
    return Array.from(subjects).sort((a, b) => a.localeCompare(b, 'ru'));
  }, [lessonRequirements, customSubjects]);

  const canSave = teacher.trim() && teacherNameSet.has(teacher.trim()) && className && subject.trim() && count >= 1;

  // Build and add the lesson
  const doAddLesson = useCallback((addSubject?: string) => {
    const trimmedSubject = subject.trim();
    const trimmedTeacher = teacher.trim();
    const trimmedGroup = groupSuffix.trim();
    const isGroup = trimmedGroup.length > 0;
    const classOrGroup = isGroup ? `${className} (${trimmedGroup})` : className;
    const trimmedTeacher2 = teacher2.trim();

    if (addSubject) {
      addCustomSubject(addSubject);
    }

    // For group lessons, look up the group definition to find its parallel group
    let parallelGroup: string | undefined;
    if (isGroup) {
      const groupDef = groups.find(g => g.name === classOrGroup);
      parallelGroup = groupDef?.parallelGroup;
    }

    const lesson: LessonRequirement = {
      id: initialLesson?.id ?? generateId('temp'),
      type: isGroup ? 'group' : 'class',
      classOrGroup,
      subject: trimmedSubject,
      teacher: trimmedTeacher,
      countPerWeek: count,
      ...(isGroup ? { className } : {}),
      ...(parallelGroup ? { parallelGroup } : {}),
      ...(trimmedTeacher2 && teacherNameSet.has(trimmedTeacher2) ? { teacher2: trimmedTeacher2 } : {}),
      ...(compensationType !== 'none' ? { compensationType: compensationType as 'budget' | 'union' } : {}),
    };

    if (!deferCommit) {
      if (initialLesson) updateTemporaryLesson(lesson);
      else addTemporaryLesson(lesson);
    }

    // Reset form
    setTeacher('');
    setTeacher2('');
    setSubject('');
    setCount(1);
    setGroupSuffix('');
    setCompensationType('none');
    setConfirmState(null);
    onSaved?.(lesson);
    onClose();
  }, [className, subject, teacher, teacher2, count, groupSuffix, compensationType, teacherNameSet, groups, addTemporaryLesson, updateTemporaryLesson, initialLesson, deferCommit, onClose, onSaved, addCustomSubject]);

  const handleSave = useCallback(() => {
    if (!canSave) return;

    const trimmedSubject = subject.trim();
    const trimmedTeacher = teacher.trim();
    const trimmedGroup = groupSuffix.trim();
    const isGroup = trimmedGroup.length > 0;
    const classOrGroup = isGroup ? `${className} (${trimmedGroup})` : className;
    const candidate: LessonRequirement = {
      id: 'candidate',
      type: isGroup ? 'group' : 'class',
      classOrGroup,
      ...(isGroup ? { className } : {}),
      subject: trimmedSubject,
      teacher: trimmedTeacher,
      ...(teacher2.trim() ? { teacher2: teacher2.trim() } : {}),
      countPerWeek: count,
    };

    // Check for new subject first
    const subjectSet = new Set(existingSubjects);
    if (!subjectSet.has(trimmedSubject)) {
      setConfirmState({
        type: 'newSubject',
        message: `Предмет «${trimmedSubject}» не найден в списке. Добавить в список предметов?`,
        subjectToAdd: trimmedSubject,
      });
      return;
    }

    // Check for duplicate
    const allLessons = [...lessonRequirements, ...temporaryLessons].filter(item => item.id !== initialLesson?.id);
    const duplicate = allLessons.find(r => requirementsHaveSameIdentity(r, candidate));
    if (duplicate) {
      setConfirmState({
        type: 'duplicate',
        message: `Занятие «${trimmedSubject}» (${trimmedTeacher}) для ${classOrGroup} уже существует. Добавить ещё одно?`,
      });
      return;
    }

    if (versionType === 'weekly' && compensationType === 'none') {
      setConfirmState({ type: 'missingCompensation', message: 'Тип оплаты не выбран. Сохранить как обычное дополнительное занятие без типа оплаты?' });
      return;
    }

    doAddLesson();
  }, [canSave, className, subject, teacher, teacher2, count, groupSuffix, compensationType, versionType, initialLesson, existingSubjects, lessonRequirements, temporaryLessons, doAddLesson]);

  // Handle confirm actions
  const handleConfirm = useCallback(() => {
    if (!confirmState) return;
    if (confirmState.type === 'newSubject') {
      // Add subject, then check for duplicate before adding lesson
      addCustomSubject(confirmState.subjectToAdd);

      const trimmedSubject = subject.trim();
      const trimmedTeacher = teacher.trim();
      const trimmedGroup = groupSuffix.trim();
      const isGroup = trimmedGroup.length > 0;
      const classOrGroup = isGroup ? `${className} (${trimmedGroup})` : className;
      const candidate: LessonRequirement = {
        id: 'candidate', type: isGroup ? 'group' : 'class', classOrGroup,
        ...(isGroup ? { className } : {}), subject: trimmedSubject, teacher: trimmedTeacher,
        ...(teacher2.trim() ? { teacher2: teacher2.trim() } : {}), countPerWeek: count,
      };

      const allLessons = [...lessonRequirements, ...temporaryLessons].filter(item => item.id !== initialLesson?.id);
      const duplicate = allLessons.find(r => requirementsHaveSameIdentity(r, candidate));
      if (duplicate) {
        setConfirmState({
          type: 'duplicate',
          message: `Занятие «${trimmedSubject}» (${trimmedTeacher}) для ${classOrGroup} уже существует. Добавить ещё одно?`,
        });
        return;
      }
      if (versionType === 'weekly' && compensationType === 'none') {
        setConfirmState({ type: 'missingCompensation', message: 'Тип оплаты не выбран. Сохранить как обычное дополнительное занятие без типа оплаты?' });
        return;
      }
      doAddLesson();
    } else {
      // duplicate confirmed
      doAddLesson();
    }
  }, [confirmState, subject, teacher, teacher2, count, groupSuffix, className, initialLesson, versionType, compensationType, lessonRequirements, temporaryLessons, addCustomSubject, doAddLesson]);

  const handleSkipNewSubject = useCallback(() => {
    // Don't add the subject, but still check for duplicate
    const trimmedSubject = subject.trim();
    const trimmedTeacher = teacher.trim();
    const trimmedGroup = groupSuffix.trim();
    const isGroup = trimmedGroup.length > 0;
    const classOrGroup = isGroup ? `${className} (${trimmedGroup})` : className;
    const candidate: LessonRequirement = {
      id: 'candidate', type: isGroup ? 'group' : 'class', classOrGroup,
      ...(isGroup ? { className } : {}), subject: trimmedSubject, teacher: trimmedTeacher,
      ...(teacher2.trim() ? { teacher2: teacher2.trim() } : {}), countPerWeek: count,
    };

    const allLessons = [...lessonRequirements, ...temporaryLessons].filter(item => item.id !== initialLesson?.id);
    const duplicate = allLessons.find(r => requirementsHaveSameIdentity(r, candidate));
    if (duplicate) {
      setConfirmState({
        type: 'duplicate',
        message: `Занятие «${trimmedSubject}» (${trimmedTeacher}) для ${classOrGroup} уже существует. Добавить ещё одно?`,
      });
      return;
    }
    if (versionType === 'weekly' && compensationType === 'none') {
      setConfirmState({ type: 'missingCompensation', message: 'Тип оплаты не выбран. Сохранить как обычное дополнительное занятие без типа оплаты?' });
      return;
    }
    doAddLesson();
  }, [subject, teacher, teacher2, count, groupSuffix, className, initialLesson, versionType, compensationType, lessonRequirements, temporaryLessons, doAddLesson]);

  // Reset form when modal opens
  const handleClose = useCallback(() => {
    setTeacher('');
    setTeacher2('');
    setSubject('');
    setCount(1);
    setGroupSuffix('');
    setCompensationType('none');
    setClassName(currentClass);
    setConfirmState(null);
    onClose();
  }, [currentClass, onClose]);

  return (
    <Modal isOpen={true} onClose={handleClose} title={initialLesson ? 'Редактировать занятие' : 'Добавить занятие'} size="small">
      <div className={formStyles.form}>
        <p style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)', margin: '0 0 var(--spacing-sm) 0', textAlign: 'center' }}>
          Временное занятие действует только в этой версии расписания
        </p>

        {confirmState && (
          <div style={{
            background: 'var(--color-bg-warning, #fff3cd)',
            border: '1px solid var(--color-border-warning, #ffc107)',
            borderRadius: 'var(--radius-sm, 4px)',
            padding: 'var(--spacing-sm)',
            marginBottom: 'var(--spacing-sm)',
          }}>
            <p style={{ margin: '0 0 var(--spacing-xs) 0', fontSize: 'var(--font-size-sm)' }}>
              {confirmState.message}
            </p>
            <div style={{ display: 'flex', gap: 'var(--spacing-xs)', justifyContent: 'flex-end' }}>
              {confirmState.type === 'newSubject' ? (
                <>
                  <Button variant="ghost" size="small" onClick={() => setConfirmState(null)}>
                    Отмена
                  </Button>
                  <Button variant="secondary" size="small" onClick={handleSkipNewSubject}>
                    Не добавлять
                  </Button>
                  <Button variant="primary" size="small" onClick={handleConfirm}>
                    Создать предмет
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="ghost" size="small" onClick={() => setConfirmState(null)}>
                    Отмена
                  </Button>
                  <Button variant="primary" size="small" onClick={handleConfirm}>
                    {confirmState.type === 'missingCompensation' ? 'Сохранить без типа' : 'Добавить всё равно'}
                  </Button>
                </>
              )}
            </div>
          </div>
        )}

        <FormField label="Учитель">
          <DatalistInput
            id="temp-lesson-teacher-options"
            options={teacherNames}
            value={teacher}
            onChange={setTeacher}
            placeholder="Начните вводить фамилию..."
          />
        </FormField>

        {versionType === 'weekly' && (
          <FormField label="Тип">
            <select
              className={formStyles.input}
              value={compensationType}
              onChange={(e) => setCompensationType(e.target.value as CompensationType)}
              style={{ maxWidth: 220 }}
            >
              <option value="none">—</option>
              <option value="budget">Замена (бюджет)</option>
              <option value="union">Замена (проф.)</option>
            </select>
          </FormField>
        )}

        <FormField label="Второй учитель (необязательно)">
          <DatalistInput
            id="temp-lesson-teacher2-options"
            options={teacherNames}
            value={teacher2}
            onChange={setTeacher2}
            placeholder="Начните вводить фамилию..."
          />
        </FormField>

        <FormField label="Класс">
          <select
            className={formStyles.input}
            value={className}
            onChange={(e) => setClassName(e.target.value)}
            disabled={!!initialLesson}
          >
            {classes.map(cls => (
              <option key={cls.name} value={cls.name}>{cls.name}</option>
            ))}
          </select>
        </FormField>

        <FormField label="Группа (необязательно)">
          <input
            type="text"
            className={formStyles.input}
            value={groupSuffix}
            onChange={(e) => setGroupSuffix(e.target.value)}
            disabled={!!initialLesson}
            placeholder="например, д"
            style={{ maxWidth: 150 }}
          />
        </FormField>

        <FormField label="Предмет">
          <DatalistInput
            id="temp-lesson-subject-options"
            options={existingSubjects}
            value={subject}
            onChange={setSubject}
            placeholder="Выберите или введите предмет"
          />
        </FormField>

        <FormField label="Количество">
          <input
            type="number"
            className={formStyles.input}
            value={count}
            onChange={(e) => setCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
            min={1}
            max={10}
            style={{ maxWidth: 100 }}
          />
        </FormField>

        <FormActions
          onCancel={handleClose}
          onSave={handleSave}
          disabled={!canSave || !!confirmState}
          saveLabel={initialLesson ? 'Сохранить' : 'Добавить'}
        />
      </div>
    </Modal>
  );
}
