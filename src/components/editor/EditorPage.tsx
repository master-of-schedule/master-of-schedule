/**
 * EditorPage - Main schedule editor layout
 */

import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import type { Day, LessonNumber, Room, ScheduledLesson, LessonRequirement, Teacher } from '@/types';
import { useUIStore, useDataStore, useScheduleStore, usePartnerStore } from '@/stores';
import { useShallow } from 'zustand/react/shallow';
import { createVersion, updateVersionSchedule, updateVersionMetadata } from '@/db';
import { exportToJson, saveJsonFile } from '@/db/import-export';
import {
  createScheduledLesson,
  createReplacementRoomDialog,
  createPendingPartnerMerge,
  findRequirementForScheduledLesson,
  getAssigningLesson,
  getAssigningRemovedLessonIds,
  getAvailableRooms,
  findLessonListCleanupPlan,
  getLessonListCleanupSignature,
  LESSON_LIST_RECONCILIATION_ENABLED,
  shouldShowLessonListCleanupPrompt,
  getCopiedLesson,
  getMovingLesson,
  getUnscheduledLessons,
  isRoomAvailable,
  mergeWithTemporaryLessons,
  supportsForcePlacement,
} from '@/logic';
import { ClassSelector } from './ClassSelector';
import { pickFirstEditableClass } from './classSelection';
import { ScheduleGrid } from './ScheduleGrid';
import { UnscheduledPanel } from './UnscheduledPanel';
import { ProtocolPanel } from './ProtocolPanel';
import { RoomPicker } from './RoomPicker';
import { ReplacementPanel } from './ReplacementPanel';
import { AddTemporaryLessonModal } from './AddTemporaryLessonModal';
import { AbsentPanel } from './AbsentPanel';
import { RoomPanel } from './RoomPanel';
import { ValidationPanel } from './ValidationPanel';
import { ContextMenu, ContextMenuItem, ContextMenuDivider } from '@/components/common/ContextMenu';
import { Button } from '@/components/common/Button';
import { Modal } from '@/components/common/Modal';
import { HintBar } from '@/components/common/HintBar';
import { useToast } from '@/components/common/toastContext';
import { useEditorDialogState } from '@/hooks/useEditorDialogState';
import { useEditorKeyboard } from '@/hooks/useEditorKeyboard';
import { useActiveRequirements } from '@/hooks/useActiveRequirements';
import { findLessonListChanges } from '@/logic/lessonLists';
import styles from './EditorPage.module.css';

export function EditorPage() {
  const {
    currentClass, setCurrentClass, interaction, selectLesson,
    contextMenu, closeContextMenu, selectedCells, clearCellSelection,
    setCopiedLesson, setMovingLesson, cancelInteraction, absentTeacher,
  } = useUIStore(useShallow((s) => ({
    currentClass: s.currentClass,
    setCurrentClass: s.setCurrentClass,
    interaction: s.interaction,
    selectLesson: s.selectLesson,
    contextMenu: s.contextMenu,
    closeContextMenu: s.closeContextMenu,
    selectedCells: s.selectedCells,
    clearCellSelection: s.clearCellSelection,
    setCopiedLesson: s.setCopiedLesson,
    setMovingLesson: s.setMovingLesson,
    cancelInteraction: s.cancelInteraction,
    absentTeacher: s.absentTeacher,
  })));
  const selectedLesson = getAssigningLesson(interaction);
  const selectedRemovedLessonIds = getAssigningRemovedLessonIds(interaction);
  const copiedLesson = getCopiedLesson(interaction);
  const movingLesson = getMovingLesson(interaction);

  const {
    classes, gapExcludedClasses, teachers, rooms, isReadOnlyYear,
  } = useDataStore(useShallow((s) => ({
    classes: s.classes,
    gapExcludedClasses: s.gapExcludedClasses,
    teachers: s.teachers,
    rooms: s.rooms,
    isReadOnlyYear: s.isReadOnlyYear,
  })));
  const requirements = useActiveRequirements();

  const {
    assignLesson, removeLesson, removeLessonTemporarily, removeLessons, changeRoom, undo, redo,
    historyIndex, historyLength, schedule, versionId, versionType, versionName, lessonListId, lessonListSnapshot,
    isDirty, jsonIsDirty, markSaved, markJsonSaved, temporaryLessons,
    lessonStatuses, acknowledgedConflictKeys, mondayDate, versionDaysPerWeek,
    removedLessons, sickLeaves, mergePartnerLesson,
  } = useScheduleStore(useShallow((s) => ({
    assignLesson: s.assignLesson,
    removeLesson: s.removeLesson,
    removeLessonTemporarily: s.removeLessonTemporarily,
    removeLessons: s.removeLessons,
    changeRoom: s.changeRoom,
    undo: s.undo,
    redo: s.redo,
    historyIndex: s.historyIndex,
    historyLength: s.history.length,
    schedule: s.schedule,
    versionId: s.versionId,
    versionType: s.versionType,
    versionName: s.versionName,
    lessonListId: s.lessonListId,
    lessonListSnapshot: s.lessonListSnapshot,
    isDirty: s.isDirty,
    jsonIsDirty: s.jsonIsDirty,
    markSaved: s.markSaved,
    markJsonSaved: s.markJsonSaved,
    temporaryLessons: s.temporaryLessons,
    lessonStatuses: s.lessonStatuses,
    removedLessons: s.removedLessons,
    sickLeaves: s.sickLeaves,
    mergePartnerLesson: s.mergePartnerLesson,
    acknowledgedConflictKeys: s.acknowledgedConflictKeys,
    mondayDate: s.mondayDate,
    versionDaysPerWeek: s.versionDaysPerWeek,
  })));

  const { partnerData, clearPartnerFile } = usePartnerStore(useShallow((s) => ({
    partnerData: s.partnerData,
    clearPartnerFile: s.clearPartnerFile,
  })));
  const restorePartnerClassLessons = useScheduleStore((s) => s.restorePartnerClassLessons);

  const [isSaving, setIsSaving] = useState(false);
  const [dismissedCleanupSignature, setDismissedCleanupSignature] = useState<string | null>(null);
  const [cleanupDeletionIds, setCleanupDeletionIds] = useState<Set<string>>(() => new Set());
  const { showToast } = useToast();

  // Track substitution metadata across the replacement → room picker flow
  const substitutionRef = useRef<{ originalTeacher: string; isUnionSubstitution?: boolean } | null>(null);

  // Student count for current class (used for room capacity validation)
  // For group lessons, skip capacity check (any group fits any room)
  const currentClassStudentCount = useMemo(() => {
    if (!currentClass) return undefined;
    if (selectedLesson?.type === 'group') return undefined;
    return classes.find(c => c.name === currentClass)?.studentCount;
  }, [currentClass, classes, selectedLesson]);

  // Contextual hint based on current editor state
  const hintText = useMemo(() => {
    if (movingLesson) return 'Кликните по свободной ячейке, куда переместить занятие. Alt+клик — поставить в обход ограничений. Esc — отмена';
    if (absentTeacher) return 'Отметьте уроки, требующие замены';
    if (copiedLesson) return 'Нажмите на ячейку для вставки (можно вставлять несколько раз). Esc — выйти из режима копирования';
    if (selectedLesson && selectedCells.length > 0) return `Занятие «${selectedLesson.subject}» выбрано. «Назначить» поставит его во все выделенные ячейки (${selectedCells.length}).`;
    if (selectedCells.length > 0) return `Выделено: ${selectedCells.length}. Delete — удалить, Ctrl+клик — добавить ещё`;
    if (selectedLesson) return supportsForcePlacement(versionType)
      ? 'Нажмите на ячейку для назначения. Alt+клик — поставить в обход ограничений.'
      : 'Нажмите на свободную ячейку сетки для назначения.';
    return 'Выберите занятие из панели «Занятия» справа или нажмите на ячейку';
  }, [movingLesson, absentTeacher, copiedLesson, selectedCells.length, selectedLesson, versionType]);

  const editorDialog = useEditorDialogState();
  const roomDialogData = editorDialog.dialog.type === 'room'
    ? editorDialog.dialog.data
    : null;
  const replacementDialogData = editorDialog.dialog.type === 'replacement'
    ? editorDialog.dialog.data
    : null;
  const changeRoomDialogData = editorDialog.dialog.type === 'changeRoom'
    ? editorDialog.dialog.data
    : null;
  const moveRoomDialogData = editorDialog.dialog.type === 'moveRoom'
    ? editorDialog.dialog.data
    : null;
  const cleanupPlan = useMemo(
    () => LESSON_LIST_RECONCILIATION_ENABLED && (versionType === 'template' || versionType === 'technical')
      ? findLessonListCleanupPlan(schedule, requirements, temporaryLessons)
      : { removals: [], missingCount: 0, excessCount: 0 },
    [schedule, requirements, temporaryLessons, versionType]
  );
  const listChanges = useMemo(() => findLessonListChanges(lessonListSnapshot, requirements), [lessonListSnapshot, requirements]);
  const hasListChanges = listChanges.added.length + listChanges.removed.length + listChanges.changed.length > 0;
  const cleanupSignature = useMemo(
    () => `${getLessonListCleanupSignature(cleanupPlan)}|${JSON.stringify(listChanges)}`,
    [cleanupPlan, listChanges]
  );
  const shouldShowCleanupPrompt = shouldShowLessonListCleanupPrompt(
    cleanupPlan,
    isReadOnlyYear,
    cleanupSignature,
    dismissedCleanupSignature,
    versionType === 'template' || versionType === 'technical'
  ) || (versionType !== 'weekly' && !isReadOnlyYear && hasListChanges && cleanupSignature !== dismissedCleanupSignature);

  useEffect(() => {
    setCleanupDeletionIds(new Set());
  }, [cleanupSignature]);

  // Partner modal state (Z35-4 / Z39-3: open AddTemporaryLessonModal from ReplacementPanel partner section)
  const [partnerModal, setPartnerModal] = useState<{
    teacher: string;
    subject: string;
    /** Source slot — used on confirm to remove original group lessons and open room picker */
    sourceDay: Day;
    sourceLessonNum: LessonNumber;
    partnerLessonIndex: number;
  } | null>(null);
  const [pendingPartnerMerge, setPendingPartnerMerge] = useState<ReturnType<typeof createPendingPartnerMerge> | null>(null);

  // Paste warning state (replaces window.confirm/alert to avoid React crash)
  const [pasteWarning, setPasteWarning] = useState<{
    type: 'extra' | 'roomBusy';
    message: string;
    day: Day;
    lessonNum: LessonNumber;
    lesson: ScheduledLesson;
    /** For roomBusy: lesson with room cleared */
    lessonWithoutRoom?: ScheduledLesson;
  } | null>(null);

  // Set initial class if none selected — pick the first non-partner, non-excluded class
  useEffect(() => {
    if (!currentClass && classes.length > 0) {
      const firstClass = pickFirstEditableClass(classes, gapExcludedClasses) ?? classes[0].name;
      setCurrentClass(firstClass);
    }
  }, [currentClass, classes, gapExcludedClasses, setCurrentClass]);

  // Keyboard shortcuts (Delete, Escape, Ctrl+Z/Y)
  const { handleDeleteSelected } = useEditorKeyboard({
    selectedCells,
    schedule,
    removeLessons,
    clearSelectedCells: clearCellSelection,
    cancelInteraction,
    undo,
    redo,
    canUndo: historyIndex > 0,
    canRedo: historyIndex < historyLength - 1,
    onUndoEmpty: () => showToast('Нечего отменять', 'info'),
    onRedoEmpty: () => showToast('Нечего повторить', 'info'),
    closeContextMenu,
    closeEditorDialog: editorDialog.close,
  });

  // Handle room selection for lesson assignment (single or bulk)
  const handleRoomSelect = useCallback(
    (room: Room) => {
      if (!selectedLesson || !roomDialogData) return;

      if (pendingPartnerMerge && currentClass) {
        mergePartnerLesson({
          className: currentClass,
          day: pendingPartnerMerge.sourceDay,
          lessonNum: pendingPartnerMerge.sourceLessonNum,
          partnerLessonIndex: pendingPartnerMerge.partnerLessonIndex,
          requirement: pendingPartnerMerge.requirement,
          room: room.shortName,
        });
        setPendingPartnerMerge(null);
        setPartnerModal(null);
        editorDialog.close();
        selectLesson(null);
        return;
      }

      // Bulk assignment mode
      if (roomDialogData.bulkCells && roomDialogData.bulkCells.length > 0) {
        for (const cell of roomDialogData.bulkCells) {
          const lesson = createScheduledLesson(selectedLesson, room.shortName);
          assignLesson({
            className: cell.className,
            day: cell.day,
            lessonNum: cell.lessonNum,
            lesson,
            removedLessonIds: selectedRemovedLessonIds,
          });
        }
        clearCellSelection();
      } else if (currentClass) {
        if (roomDialogData.replacementSource) {
          removeLesson(roomDialogData.replacementSource);
        }

        // Single cell assignment
        const opts = {
          originalTeacher: substitutionRef.current?.originalTeacher,
          isSubstitution: substitutionRef.current ? true : undefined,
          isUnionSubstitution: substitutionRef.current?.isUnionSubstitution ? true : undefined,
          forceOverride: roomDialogData.forceOverride ? true : undefined,
        };
        substitutionRef.current = null;
        const lesson = createScheduledLesson(selectedLesson, room.shortName, opts);

        assignLesson({
          className: currentClass,
          day: roomDialogData.day,
          lessonNum: roomDialogData.lessonNum,
          lesson,
          removedLessonIds: selectedRemovedLessonIds,
        });
      }

      editorDialog.close();
      selectLesson(null);
    },
    [selectedLesson, selectedRemovedLessonIds, roomDialogData, currentClass, assignLesson, removeLesson, editorDialog, selectLesson, clearCellSelection, pendingPartnerMerge, mergePartnerLesson]
  );

  // Clear partner file and restore saved partner class schedules
  const handleClearPartnerFile = useCallback(async () => {
    const savedSchedule = await clearPartnerFile();
    if (savedSchedule && Object.keys(savedSchedule).length > 0) {
      restorePartnerClassLessons(savedSchedule);
    }
  }, [clearPartnerFile, restorePartnerClassLessons]);

  const handleDeleteCleanupSelection = useCallback((deletionIds = cleanupDeletionIds) => {
    const toRemove = cleanupPlan.removals.filter(removal => deletionIds.has(removal.lesson.id));
    if (toRemove.length > 0) {
      removeLessons(toRemove.map(removal => ({
        className: removal.className,
        day: removal.day,
        lessonNum: removal.lessonNum,
        lessonIndex: removal.lessonIndex,
      })));
      showToast(`Удалено из сетки: ${toRemove.length}`, 'success');
    }
    setDismissedCleanupSignature(null);
  }, [cleanupDeletionIds, cleanupPlan.removals, removeLessons, showToast]);

  const toggleCleanupDeletion = useCallback((lessonId: string) => {
    setCleanupDeletionIds((current) => {
      const next = new Set(current);
      if (next.has(lessonId)) next.delete(lessonId);
      else next.add(lessonId);
      return next;
    });
  }, []);

  // Handle save
  const handleSave = useCallback(async () => {
    if (isSaving) return;
    setIsSaving(true);
    try {
      const name = versionName || `Расписание ${new Date().toLocaleDateString('ru-RU')}`;

      if (versionId) {
        // Update existing version
        await updateVersionSchedule(
          versionId, schedule, undefined, temporaryLessons, lessonStatuses,
          acknowledgedConflictKeys, removedLessons, sickLeaves
        );
        await updateVersionMetadata(versionId, { name });
        markSaved(versionId, name);
      } else {
        // Create new version
        const version = await createVersion({
          name,
          type: versionType,
          lessonListId,
          lessonListSnapshot,
          schedule,
          temporaryLessons,
          lessonStatuses,
          removedLessons,
          sickLeaves,
          acknowledgedConflictKeys,
          mondayDate: mondayDate ?? undefined,
          daysPerWeek: versionDaysPerWeek ?? undefined,
        });
        markSaved(version.id, name);
      }
      showToast('Расписание сохранено', 'success');
    } catch (err) {
      console.error('Save error:', err);
      showToast('Ошибка сохранения', 'error');
    } finally {
      setIsSaving(false);
    }
  }, [isSaving, versionId, versionName, versionType, lessonListId, lessonListSnapshot, schedule, temporaryLessons, lessonStatuses, removedLessons, sickLeaves, acknowledgedConflictKeys, mondayDate, versionDaysPerWeek, markSaved, showToast]);

  const handleSaveJson = useCallback(async () => {
    try {
      const json = await exportToJson();
      const date = new Date().toISOString().slice(0, 10);
      const result = await saveJsonFile(json, `timetable-${date}.json`);
      if (result === 'cancelled') return;
      markJsonSaved();
      showToast(
        result === 'saved' ? 'Файл сохранён' : 'Окно сохранения открыто в браузере',
        result === 'saved' ? 'success' : 'info'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ошибка экспорта';
      showToast(msg, 'error');
    }
  }, [markJsonSaved, showToast]);

  // Handle cell click to assign lesson (or paste copied lesson)
  const handleAssignLesson = useCallback(
    (day: Day, lessonNum: LessonNumber) => {
      // Move mode: user clicked target cell, open room picker
      if (movingLesson && currentClass) {
        editorDialog.openMoveRoom({ day, lessonNum });
        return;
      }

      // Paste copied lesson (duplicate semantics: source stays, copy added)
      if (copiedLesson && currentClass) {
        const req = copiedLesson.requirement;

        // Build the lesson to paste
        const lesson = createScheduledLesson(req, copiedLesson.room);

        // Check remaining count using current schedule (source not removed)
        const mergedReqs = mergeWithTemporaryLessons(requirements, temporaryLessons);
        const unscheduled = getUnscheduledLessons(mergedReqs, schedule, currentClass);
        const remaining = unscheduled.find(u => u.requirement.id === req.id)?.remaining ?? 0;

        if (remaining <= 0) {
          setPasteWarning({
            type: 'extra',
            message: `Все занятия «${req.subject} ${req.teacher}» для класса ${currentClass} уже расставлены. Добавить лишнее занятие?`,
            day, lessonNum, lesson,
          });
          return;
        }

        // Check room availability
        if (lesson.room) {
          const targetStudentCount = req.type === 'group'
            ? undefined
            : classes.find(c => c.name === currentClass)?.studentCount;
          const roomFree = isRoomAvailable(schedule, rooms, lesson.room, day, lessonNum, classes, targetStudentCount, currentClass);
          if (!roomFree) {
            let occupant = '';
            for (const [cn, classSchedule] of Object.entries(schedule)) {
              const slotLessons = classSchedule[day]?.[lessonNum]?.lessons ?? [];
              for (const l of slotLessons) {
                if (l.room === lesson.room) {
                  occupant = `${l.subject} ${l.teacher} (${cn})`;
                  break;
                }
              }
              if (occupant) break;
            }
            setPasteWarning({
              type: 'roomBusy',
              message: `Кабинет ${lesson.room} занят: ${occupant}. Вставить без кабинета?`,
              day, lessonNum, lesson,
              lessonWithoutRoom: { ...lesson, room: '' },
            });
            return;
          }
        }

        assignLesson({ className: currentClass, day, lessonNum, lesson });
        // Keep copy mode active for multi-paste (Z31-4) — Esc or selecting another lesson exits
        return;
      }

      // Normal flow: open room picker for selected lesson
      if (!selectedLesson) return;
      editorDialog.openRoom({ day, lessonNum });
    },
    [movingLesson, copiedLesson, selectedLesson, currentClass, schedule, rooms, classes, requirements, temporaryLessons, assignLesson, editorDialog]
  );

  // Handle quick assign (double-click) - auto-select first available room
  const handleQuickAssign = useCallback(
    (day: Day, lessonNum: LessonNumber) => {
      if (!selectedLesson || !currentClass) return;

      const availableRooms = getAvailableRooms(schedule, rooms, day, lessonNum, classes, currentClassStudentCount, currentClass);
      if (availableRooms.length === 0) {
        // No rooms available, open picker to show message
        editorDialog.openRoom({ day, lessonNum });
        return;
      }

      // Auto-select first available room
      const room = availableRooms[0];
      const lesson = createScheduledLesson(selectedLesson, room.shortName);

      assignLesson({
        className: currentClass,
        day,
        lessonNum,
        lesson,
        removedLessonIds: selectedRemovedLessonIds,
      });

      selectLesson(null);
    },
    [selectedLesson, selectedRemovedLessonIds, currentClass, schedule, rooms, classes, currentClassStudentCount, assignLesson, selectLesson, editorDialog]
  );

  const handleForceAssign = useCallback(
    (day: Day, lessonNum: LessonNumber) => {
      if (movingLesson) {
        editorDialog.openMoveRoom({ day, lessonNum, forceOverride: true });
        return;
      }
      if (!selectedLesson) return;
      editorDialog.openRoom({ day, lessonNum, forceOverride: true });
    },
    [movingLesson, selectedLesson, editorDialog]
  );

  // Context menu handlers
  const handleRemoveLesson = useCallback(() => {
    if (!contextMenu.cellRef || contextMenu.lessonIndex === null) return;
    removeLesson({
      className: contextMenu.cellRef.className,
      day: contextMenu.cellRef.day,
      lessonNum: contextMenu.cellRef.lessonNum,
      lessonIndex: contextMenu.lessonIndex,
    });
    closeContextMenu();
  }, [contextMenu, removeLesson, closeContextMenu]);

  const handleRemoveLessonTemporarily = useCallback(() => {
    if (!contextMenu.cellRef || contextMenu.lessonIndex === null) return;
    removeLessonTemporarily({
      className: contextMenu.cellRef.className,
      day: contextMenu.cellRef.day,
      lessonNum: contextMenu.cellRef.lessonNum,
      lessonIndex: contextMenu.lessonIndex,
    });
    closeContextMenu();
  }, [contextMenu, removeLessonTemporarily, closeContextMenu]);

  // Open replacement picker
  const handleOpenReplace = useCallback(() => {
    if (!contextMenu.cellRef) return;
    const { className, day, lessonNum } = contextMenu.cellRef;
    const lessons = schedule[className]?.[day]?.[lessonNum]?.lessons ?? [];
    const currentLessonData = contextMenu.lessonIndex === null
      ? undefined
      : lessons[contextMenu.lessonIndex];

    editorDialog.openReplacement({
      day,
      lessonNum,
      lessonIndex: contextMenu.lessonIndex,
      currentLesson: currentLessonData ? {
        subject: currentLessonData.subject,
        teacher: currentLessonData.teacher,
        teacher2: currentLessonData.teacher2,
        group: currentLessonData.group,
      } : undefined,
    });
    closeContextMenu();
  }, [contextMenu, schedule, closeContextMenu, editorDialog]);

  // Open change room picker
  const handleOpenChangeRoom = useCallback(() => {
    if (!contextMenu.cellRef || contextMenu.lessonIndex === null) return;
    const { className, day, lessonNum } = contextMenu.cellRef;
    const lessons = schedule[className]?.[day]?.[lessonNum]?.lessons ?? [];
    const lesson = lessons[contextMenu.lessonIndex];
    if (!lesson) return;

    editorDialog.openChangeRoom({
      day,
      lessonNum,
      lessonIndex: contextMenu.lessonIndex,
      subject: lesson.subject,
      teacher: lesson.teacher,
      isGroup: !!lesson.group,
    });
    closeContextMenu();
  }, [contextMenu, schedule, closeContextMenu, editorDialog]);

  // Handle copy lesson from context menu
  const handleCopyLesson = useCallback(() => {
    if (!contextMenu.cellRef || contextMenu.lessonIndex === null) return;
    const { className: cellClass, day, lessonNum } = contextMenu.cellRef;
    const lessons = schedule[cellClass]?.[day]?.[lessonNum]?.lessons ?? [];
    const lesson = lessons[contextMenu.lessonIndex];
    if (!lesson) return;

    const mergedReqs = mergeWithTemporaryLessons(requirements, temporaryLessons);
    const req = findRequirementForScheduledLesson(mergedReqs, lesson, cellClass);
    if (!req) return;

    setCopiedLesson({
      requirement: req,
      room: lesson.room,
      sourceRef: {
        className: cellClass,
        day,
        lessonNum,
        lessonIndex: contextMenu.lessonIndex,
      },
    });
    closeContextMenu();
  }, [contextMenu, schedule, requirements, temporaryLessons, setCopiedLesson, closeContextMenu]);

  // Handle move lesson from context menu
  const handleStartMove = useCallback(() => {
    if (!contextMenu.cellRef || contextMenu.lessonIndex === null) return;
    const { className: cellClass, day, lessonNum } = contextMenu.cellRef;
    const lessons = schedule[cellClass]?.[day]?.[lessonNum]?.lessons ?? [];
    const lesson = lessons[contextMenu.lessonIndex];
    if (!lesson) return;

    const mergedReqs = mergeWithTemporaryLessons(requirements, temporaryLessons);
    const req = findRequirementForScheduledLesson(mergedReqs, lesson, cellClass);
    if (!req) return;

    setMovingLesson({
      sourceRef: { className: cellClass, day, lessonNum, lessonIndex: contextMenu.lessonIndex },
      requirement: req,
      room: lesson.room,
      teacher: lesson.teacher,
      originalTeacher: lesson.originalTeacher,
      isSubstitution: lesson.isSubstitution,
    });
    closeContextMenu();
  }, [contextMenu, schedule, requirements, temporaryLessons, setMovingLesson, closeContextMenu]);

  // Handle room selection for change room
  const handleChangeRoomSelect = useCallback(
    (room: Room) => {
      if (!changeRoomDialogData || !currentClass) return;
      changeRoom({
        className: currentClass,
        day: changeRoomDialogData.day,
        lessonNum: changeRoomDialogData.lessonNum,
        lessonIndex: changeRoomDialogData.lessonIndex,
        newRoom: room.shortName,
      });
      editorDialog.close();
    },
    [changeRoomDialogData, currentClass, changeRoom, editorDialog]
  );

  // Handle room selection for move operation
  const handleMoveRoomSelect = useCallback(
    (room: Room) => {
      if (!movingLesson || !moveRoomDialogData || !currentClass) return;

      // Remove from source
      const removedLessonId = removeLesson(movingLesson.sourceRef);

      // Assign at target with new room, preserving substitution metadata
      const lesson = createScheduledLesson(movingLesson.requirement, room.shortName, {
        originalTeacher: movingLesson.originalTeacher,
        isSubstitution: movingLesson.isSubstitution,
        forceOverride: moveRoomDialogData.forceOverride,
      });
      assignLesson({
        className: currentClass,
        day: moveRoomDialogData.day,
        lessonNum: moveRoomDialogData.lessonNum,
        lesson,
        removedLessonIds: removedLessonId ? [removedLessonId] : undefined,
      });

      editorDialog.close();
      cancelInteraction();
    },
    [movingLesson, moveRoomDialogData, currentClass, removeLesson, assignLesson, editorDialog, cancelInteraction]
  );

  // Handle replacement selection - removes old lesson, opens room picker for new
  const handleReplacementSelect = useCallback(
    (lesson: LessonRequirement) => {
      if (!replacementDialogData || !currentClass) return;

      // Defer removing the old lesson until a room is confirmed. Closing the
      // picker must leave both occupied and empty target cells unchanged.
      selectLesson(lesson);
      editorDialog.openRoom(createReplacementRoomDialog(replacementDialogData, currentClass));
    },
    [replacementDialogData, currentClass, selectLesson, editorDialog]
  );

  // Handle substitute teacher selection from replacement panel
  const handleSubstituteSelect = useCallback(
    (teacher: Teacher) => {
      if (!replacementDialogData || !currentClass) return;

      // Remember this is a substitution
      substitutionRef.current = {
        originalTeacher: replacementDialogData.currentLesson?.teacher ?? '',
      };

      // Create synthetic requirement for the substitute teacher
      const group = replacementDialogData.currentLesson?.group;
      const syntheticReq: LessonRequirement = {
        id: `substitute-${teacher.name}`,
        type: group ? 'group' : 'class',
        classOrGroup: group ?? currentClass,
        subject: replacementDialogData.currentLesson?.subject ?? '',
        teacher: teacher.name,
        countPerWeek: 1,
        ...(group ? { className: currentClass } : {}),
      };

      // Select and open room picker (same flow as handleReplacementSelect)
      selectLesson(syntheticReq);
      editorDialog.openRoom(createReplacementRoomDialog(replacementDialogData, currentClass));
    },
    [replacementDialogData, currentClass, selectLesson, editorDialog]
  );

  // Handle union (профсоюз) substitute teacher selection — same flow but marks isUnionSubstitution
  const handleUnionSubstituteSelect = useCallback(
    (teacher: Teacher) => {
      if (!replacementDialogData || !currentClass) return;

      substitutionRef.current = {
        originalTeacher: replacementDialogData.currentLesson?.teacher ?? '',
        isUnionSubstitution: true,
      };

      const group = replacementDialogData.currentLesson?.group;
      const syntheticReq: LessonRequirement = {
        id: `union-substitute-${teacher.name}`,
        type: group ? 'group' : 'class',
        classOrGroup: group ?? currentClass,
        subject: replacementDialogData.currentLesson?.subject ?? '',
        teacher: teacher.name,
        countPerWeek: 1,
        ...(group ? { className: currentClass } : {}),
      };

      selectLesson(syntheticReq);
      editorDialog.openRoom(createReplacementRoomDialog(replacementDialogData, currentClass));
    },
    [replacementDialogData, currentClass, selectLesson, editorDialog]
  );

  // Handle partner select (Z35-4 / Z39-3): open AddTemporaryLessonModal with pre-filled teacher + subject
  const handlePartnerSelect = useCallback((teacher: string, subject: string, partnerLessonIndex: number) => {
    if (!replacementDialogData) return;
    setPartnerModal({
      teacher,
      subject,
      sourceDay: replacementDialogData.day,
      sourceLessonNum: replacementDialogData.lessonNum,
      partnerLessonIndex,
    });
    editorDialog.close();
  }, [replacementDialogData, editorDialog]);

  // Keep the draft pending until a room is confirmed; cancellation changes nothing.
  const handlePartnerMergeSaved = useCallback((lesson: LessonRequirement) => {
    if (!partnerModal || !currentClass) return;
    const { sourceDay, sourceLessonNum, partnerLessonIndex } = partnerModal;
    setPendingPartnerMerge(createPendingPartnerMerge({ sourceDay, sourceLessonNum, partnerLessonIndex }, lesson));
    selectLesson(lesson);
    editorDialog.openRoom({ day: sourceDay, lessonNum: sourceLessonNum });
  }, [partnerModal, currentClass, selectLesson, editorDialog]);

  // Handle bulk assign - open room picker for all selected cells
  const handleBulkAssign = useCallback(() => {
    if (!selectedLesson || selectedCells.length === 0) return;
    // Use first cell's day/lessonNum for room picker display, but assign to all cells
    const firstCell = selectedCells[0];
    editorDialog.openRoom({
      day: firstCell.day,
      lessonNum: firstCell.lessonNum,
      bulkCells: selectedCells,
    });
  }, [selectedLesson, selectedCells, editorDialog]);

  // Check if bulk assign is available
  const canBulkAssign = selectedLesson && selectedCells.length > 0;

  return (
    <div className={styles.page}>
      <div className={styles.sidebar}>
        <ClassSelector />
        <ValidationPanel />
        <ProtocolPanel />
      </div>

      <div className={styles.main}>
        {currentClass ? (
          <>
            <div className={styles.gridHeader}>
              <h2 className={styles.className}>{currentClass}</h2>
              <div className={styles.headerActions}>
                {canBulkAssign && (
                  <Button
                    variant="primary"
                    size="small"
                    onClick={handleBulkAssign}
                    title={`Назначить "${selectedLesson?.subject}" на ${selectedCells.length} ячеек`}
                  >
                    Назначить ({selectedCells.length})
                  </Button>
                )}
                {partnerData && (
                  <Button
                    variant="secondary"
                    size="small"
                    onClick={handleClearPartnerFile}
                    title="Убрать загруженный JSON партнёра"
                  >
                    Отменить JSON партнёра
                  </Button>
                )}
                <Button
                  variant={isDirty ? 'danger' : 'secondary'}
                  size="small"
                  onClick={handleSave}
                  disabled={isSaving}
                  title="Сохранить расписание в браузере"
                >
                  {isSaving ? 'Сохранение...' : isDirty ? 'Сохранить действие*' : 'Сохранить действие'}
                </Button>
                <Button
                  variant={jsonIsDirty ? 'danger' : 'secondary'}
                  size="small"
                  onClick={handleSaveJson}
                  title={"Сохранить все данные в JSON-файл на диск.\n\nДанные в браузере теряются при:\n• очистке данных сайта или истории браузера\n• режиме инкогнито (при закрытии окна)\n• смене браузера или переустановке\n\nСохраняйте файл регулярно."}
                >
                  Сохранить файл
                </Button>
              </div>
            </div>
            {(movingLesson || absentTeacher || copiedLesson || selectedCells.length > 0 || selectedLesson) && <HintBar text={hintText} />}
            <ScheduleGrid
              className={currentClass}
              onAssignLesson={handleAssignLesson}
              onQuickAssign={handleQuickAssign}
              onNavigateToClass={setCurrentClass}
              onForceAssign={handleForceAssign}
            />
          </>
        ) : (
          <div className={styles.placeholder}>
            Выберите класс для редактирования расписания
          </div>
        )}
      </div>

      <div className={styles.rightPanel}>
        {currentClass && <UnscheduledPanel className={currentClass} />}
        {(versionType === 'weekly' || versionType === 'technical' || versionType === 'template') && <AbsentPanel />}
        {(versionType === 'weekly' || versionType === 'technical' || versionType === 'template') && <RoomPanel />}
        {replacementDialogData && currentClass && (
          <ReplacementPanel
            className={currentClass}
            day={replacementDialogData.day}
            lessonNum={replacementDialogData.lessonNum}
            currentLesson={replacementDialogData.currentLesson}
            onSelect={handleReplacementSelect}
            onSubstituteSelect={handleSubstituteSelect}
            onUnionSubstituteSelect={handleUnionSubstituteSelect}
            onPartnerSelect={handlePartnerSelect}
            onClose={editorDialog.close}
          />
        )}
      </div>

      {/* Context Menu */}
      <ContextMenu
        isOpen={contextMenu.isOpen}
        x={contextMenu.position?.x ?? 0}
        y={contextMenu.position?.y ?? 0}
        onClose={closeContextMenu}
      >
        {contextMenu.cellRef && contextMenu.lessonIndex === null && (
          <ContextMenuItem onClick={handleOpenReplace}>
            Заменить
          </ContextMenuItem>
        )}
        {contextMenu.lessonIndex !== null && (
          <>
            <ContextMenuItem onClick={handleCopyLesson}>
              Копировать
            </ContextMenuItem>
            <ContextMenuItem onClick={handleOpenReplace}>
              Заменить
            </ContextMenuItem>
            <ContextMenuItem onClick={handleStartMove}>
              Переместить
            </ContextMenuItem>
            <ContextMenuItem onClick={handleOpenChangeRoom}>
              Поменять кабинет
            </ContextMenuItem>
            {versionType === 'weekly' && (
              <ContextMenuItem onClick={handleRemoveLessonTemporarily}>
                Удалить временно
              </ContextMenuItem>
            )}
            <ContextMenuItem onClick={handleRemoveLesson}>
              {versionType === 'weekly' ? 'Снять занятие' : 'Удалить занятие'}
            </ContextMenuItem>
            <ContextMenuDivider />
          </>
        )}
        {selectedCells.length > 0 && (
          <>
            <ContextMenuItem onClick={() => { handleDeleteSelected(); closeContextMenu(); }}>
              {versionType === 'weekly' ? 'Снять все выделенные' : 'Удалить все выделенные'} ({selectedCells.length})
            </ContextMenuItem>
            <ContextMenuDivider />
          </>
        )}
        <ContextMenuItem onClick={closeContextMenu}>Отмена</ContextMenuItem>
      </ContextMenu>

      {/* Room Picker Modal */}
      {roomDialogData && (
        <RoomPicker
          isOpen={true}
          onClose={() => {
            if (pendingPartnerMerge) {
              setPendingPartnerMerge(null);
              setPartnerModal(null);
            }
            editorDialog.close();
            if (roomDialogData.fromReplacement) cancelInteraction();
          }}
          onSelect={handleRoomSelect}
          day={roomDialogData.day}
          lessonNum={roomDialogData.lessonNum}
          preferredSubject={selectedLesson?.subject}
          preferredRoom={selectedLesson ? teachers[selectedLesson.teacher]?.defaultRoom : undefined}
          studentCount={currentClassStudentCount}
          targetClassName={currentClass ?? undefined}
          allowUnavailable={roomDialogData.forceOverride}
        />
      )}

      {/* Change Room Picker Modal */}
      {changeRoomDialogData && (
        <RoomPicker
          isOpen={true}
          onClose={editorDialog.close}
          onSelect={handleChangeRoomSelect}
          day={changeRoomDialogData.day}
          lessonNum={changeRoomDialogData.lessonNum}
          preferredSubject={changeRoomDialogData.subject}
          preferredRoom={teachers[changeRoomDialogData.teacher]?.defaultRoom}
          studentCount={changeRoomDialogData.isGroup ? undefined : currentClassStudentCount}
          targetClassName={currentClass ?? undefined}
        />
      )}

      {/* Move Target Room Picker Modal */}
      {moveRoomDialogData && movingLesson && (
        <RoomPicker
          isOpen={true}
          onClose={() => {
            editorDialog.close();
            cancelInteraction();
          }}
          onSelect={handleMoveRoomSelect}
          day={moveRoomDialogData.day}
          lessonNum={moveRoomDialogData.lessonNum}
          preferredSubject={movingLesson.requirement.subject}
          preferredRoom={teachers[movingLesson.teacher]?.defaultRoom}
          studentCount={currentClassStudentCount}
          targetClassName={currentClass ?? undefined}
          allowUnavailable={moveRoomDialogData.forceOverride}
        />
      )}

      {/* Partner modal: AddTemporaryLessonModal pre-filled from ReplacementPanel partner (Z35-4 / Z39-3) */}
      {currentClass && (
        <AddTemporaryLessonModal
          isOpen={!!partnerModal}
          onClose={() => setPartnerModal(null)}
          currentClass={currentClass}
          initialTeacher={partnerModal?.teacher}
          initialSubject={partnerModal?.subject}
          onSaved={handlePartnerMergeSaved}
          deferCommit
        />
      )}

      {pasteWarning && (
        <Modal
          isOpen={true}
          onClose={() => setPasteWarning(null)}
          title="Вставка занятия"
          size="small"
          footer={
            <div style={{ display: 'flex', gap: 'var(--spacing-xs)', justifyContent: 'flex-end' }}>
              <Button variant="ghost" size="small" onClick={() => setPasteWarning(null)}>
                Отмена
              </Button>
              {pasteWarning.type === 'extra' ? (
                <Button variant="primary" size="small" onClick={() => {
                  if (!currentClass) return;
                  assignLesson({ className: currentClass, day: pasteWarning.day, lessonNum: pasteWarning.lessonNum, lesson: pasteWarning.lesson });
                  setPasteWarning(null);
                  // Keep copy mode active for multi-paste (Z31-4)
                }}>
                  Добавить
                </Button>
              ) : (
                <Button variant="primary" size="small" onClick={() => {
                  if (!currentClass) return;
                  assignLesson({ className: currentClass, day: pasteWarning.day, lessonNum: pasteWarning.lessonNum, lesson: pasteWarning.lessonWithoutRoom! });
                  setPasteWarning(null);
                  // Keep copy mode active for multi-paste (Z31-4)
                }}>
                  Вставить без кабинета
                </Button>
              )}
            </div>
          }
        >
          <p>{pasteWarning.message}</p>
        </Modal>
      )}

      {shouldShowCleanupPrompt && (
        <Modal
          isOpen={true}
          onClose={() => setDismissedCleanupSignature(cleanupSignature)}
          title="Список занятий изменился"
          size="large"
          footer={
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--spacing-xs)', justifyContent: 'flex-end' }}>
              <Button variant="ghost" size="small" onClick={() => setDismissedCleanupSignature(cleanupSignature)}>
                Закрыть
              </Button>
              <Button variant="danger" size="small" disabled={cleanupDeletionIds.size === 0} onClick={() => handleDeleteCleanupSelection()}>
                Удалить
              </Button>
            </div>
          }
        >
          <p className={styles.cleanupIntro}>
            Сверка со связанным списком занятий. {cleanupPlan.removals.length > 0 ? 'Отметьте занятия, которые нужно убрать из сетки. ' : ''}«Закрыть» ничего не меняет.
          </p>
          {listChanges.added.length > 0 && <p>Добавлено в список: {listChanges.added.map(req => `${req.classOrGroup} — ${req.subject} (${req.countPerWeek})`).join(', ')}.</p>}
          {listChanges.removed.length > 0 && <p>Удалено из списка: {listChanges.removed.map(req => `${req.classOrGroup} — ${req.subject}`).join(', ')}.</p>}
          {listChanges.changed.length > 0 && <p>Изменено в списке: {listChanges.changed.map(({ before, after }) => `${before.classOrGroup} — ${before.subject} (${before.countPerWeek}) → ${after.subject} (${after.countPerWeek})`).join(', ')}.</p>}
          {cleanupPlan.removals.length > 0 && <div className={styles.cleanupSummary}>
            <span>Отмечено к удалению: {cleanupDeletionIds.size}</span>
          </div>}
          <div className={styles.cleanupList}>
            {cleanupPlan.removals.map((removal) => {
              const isMarkedForDeletion = cleanupDeletionIds.has(removal.lesson.id);
              const reasonLabel = removal.reason === 'missing'
                ? 'нет в списке занятий'
                : 'лишних уроков сверх нормы';

              return (
                <label key={removal.lesson.id} className={styles.cleanupItem}>
                  <input
                    type="checkbox"
                    checked={isMarkedForDeletion}
                    onChange={() => toggleCleanupDeletion(removal.lesson.id)}
                  />
                  <span className={styles.cleanupDetails}>
                    <strong>{removal.lesson.subject}</strong>
                    <span>{removal.lesson.group ?? removal.className} · {removal.lesson.teacher}</span>
                    {removal.lesson.teacher2 && <span>Второй учитель: {removal.lesson.teacher2}</span>}
                    <span>{removal.day}, урок {removal.lessonNum}</span>
                  </span>
                  <span className={styles.cleanupAction}>{reasonLabel}</span>
                </label>
              );
            })}
          </div>
        </Modal>
      )}
    </div>
  );
}
