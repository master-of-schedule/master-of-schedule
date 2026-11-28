/**
 * RequirementsTable - Display and edit lesson requirements
 */

import { useState, useMemo, useCallback, useEffect } from 'react';
import type { LessonRequirement } from '@/types';
import { useDataStore } from '@/stores';
import { useDataTable } from '@/hooks/useDataTable';
import { Button } from '@/components/common/Button';
import { TableActions } from '@/components/common/TableActions';
import { useToast } from '@/components/common/toastContext';
import { RequirementEditModal } from './RequirementEditModal';
import { Modal } from '@/components/common/Modal';
import { getAllVersions } from '@/db';
import styles from './DataTable.module.css';
import { requirementsForList } from '@/logic/lessonLists';

export function RequirementsTable() {
  const allRequirements = useDataStore((state) => state.lessonRequirements);
  const lessonLists = useDataStore((state) => state.lessonLists);
  const selectedLessonListId = useDataStore((state) => state.selectedLessonListId);
  const selectLessonList = useDataStore((state) => state.selectLessonList);
  const renameLessonList = useDataStore((state) => state.renameLessonList);
  const copyLessonList = useDataStore((state) => state.copyLessonList);
  const requirements = useMemo(() => requirementsForList(allRequirements, selectedLessonListId), [allRequirements, selectedLessonListId]);
  const classes = useDataStore((state) => state.classes);
  const deleteRequirement = useDataStore((state) => state.deleteRequirement);
  const { showToast } = useToast();

  const [filterClass, setFilterClass] = useState<string>('');
  const [listName, setListName] = useState('');
  const [listAction, setListAction] = useState<'rename' | 'copy' | null>(null);
  const [affectedVersions, setAffectedVersions] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    void getAllVersions().then(versions => {
      if (active) setAffectedVersions(versions.filter(version => version.lessonListId === selectedLessonListId).map(version => version.name));
    });
    return () => { active = false; };
  }, [selectedLessonListId]);
  const [filterType, setFilterType] = useState<'all' | 'class' | 'group'>('all');
  const { search, setSearch, editingItem: editingReq, isAddingNew, copyLabel,
          openEdit, openNew, closeModal, showCopied } = useDataTable<LessonRequirement>();

  // Sort requirements by class, then subject
  const sortedRequirements = useMemo(() => {
    return [...requirements].sort((a, b) => {
      const classCompare = a.classOrGroup.localeCompare(b.classOrGroup, 'ru');
      if (classCompare !== 0) return classCompare;
      return a.subject.localeCompare(b.subject, 'ru');
    });
  }, [requirements]);

  // Filter by search, class, and type
  const filteredRequirements = useMemo(() => {
    let result = sortedRequirements;

    if (filterType !== 'all') {
      result = result.filter((r) => r.type === filterType);
    }

    if (filterClass) {
      result = result.filter(
        (r) => r.classOrGroup === filterClass || r.className === filterClass
      );
    }

    if (search.trim()) {
      const query = search.toLowerCase();
      result = result.filter(
        (r) =>
          r.subject.toLowerCase().includes(query) ||
          r.teacher.toLowerCase().includes(query) ||
          r.classOrGroup.toLowerCase().includes(query)
      );
    }

    return result;
  }, [sortedRequirements, filterClass, filterType, search]);

  const handleCopyTable = useCallback(() => {
    const header = ['Класс/Группа', 'Предмет', 'Учитель', 'Часов в неделю'].join('\t');
    const rows = filteredRequirements.map(r =>
      [r.classOrGroup, r.subject, r.teacher, r.countPerWeek].join('\t')
    );
    navigator.clipboard.writeText([header, ...rows].join('\n'));
    showCopied();
  }, [filteredRequirements, showCopied]);

  const handleDelete = useCallback(
    async (req: LessonRequirement) => {
      if (confirm(`Удалить занятие "${req.subject}" для ${req.classOrGroup}?`)) {
        await deleteRequirement(req.id);
        showToast(`Занятие «${req.subject}» удалено`, 'error');
      }
    },
    [deleteRequirement, showToast]
  );

  // Get total lessons count
  const totalLessons = useMemo(() => {
    return filteredRequirements.reduce((sum, r) => sum + r.countPerWeek, 0);
  }, [filteredRequirements]);

  const saveListName = useCallback(async () => {
    try {
      if (listAction === 'rename') await renameLessonList(selectedLessonListId, listName);
      if (listAction === 'copy') await copyLessonList(selectedLessonListId, listName);
      setListAction(null);
      showToast(listAction === 'copy' ? 'Копия списка создана' : 'Список переименован', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Не удалось сохранить список', 'error');
    }
  }, [listAction, renameLessonList, copyLessonList, selectedLessonListId, listName, showToast]);

  return (
    <div className={styles.container}>
      <div className={styles.toolbar}>
        <label htmlFor="lesson-list-select">Список занятий:</label>
        <select id="lesson-list-select" value={selectedLessonListId} onChange={event => void selectLessonList(event.target.value)}>
          {lessonLists.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}
        </select>
        <Button variant="secondary" size="small" onClick={() => {
          setListName(lessonLists.find(list => list.id === selectedLessonListId)?.name ?? '');
          setListAction('rename');
        }}>Переименовать</Button>
        <Button variant="secondary" size="small" onClick={() => {
          setListName('');
          setListAction('copy');
        }}>Сохранить как</Button>
      </div>
      {affectedVersions.length > 0 && <p role="note" style={{ margin: '0 0 var(--spacing-sm)' }}>
        Изменения в этом списке затронут версии: {affectedVersions.join(', ')}.
      </p>}
      <div className={styles.toolbar}>
        <input
          type="text"
          className={styles.search}
          placeholder="Поиск по предмету, учителю..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className={styles.search}
          style={{ maxWidth: 150 }}
          value={filterClass}
          onChange={(e) => setFilterClass(e.target.value)}
        >
          <option value="">Все классы</option>
          {classes.map((c) => (
            <option key={c.id} value={c.name}>
              {c.name}
            </option>
          ))}
        </select>
        <div style={{ display: 'flex', gap: 2 }}>
          {(['all', 'class', 'group'] as const).map((t) => (
            <Button
              key={t}
              variant={filterType === t ? 'primary' : 'secondary'}
              size="small"
              onClick={() => setFilterType(t)}
            >
              {t === 'all' ? 'Все' : t === 'class' ? 'Классные' : 'Групповые'}
            </Button>
          ))}
        </div>
        <Button variant="primary" onClick={openNew} title="Добавить запись вручную">
          + Добавить
        </Button>
        <Button variant="secondary" onClick={handleCopyTable} title="Скопировать таблицу в буфер обмена (TSV)">
          {copyLabel}
        </Button>
      </div>

      <div className={styles.tableWrapper}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Класс</th>
              <th>Предмет</th>
              <th>Учитель</th>
              <th>Часов</th>
              <th className={styles.actionsColumn}></th>
            </tr>
          </thead>
          <tbody>
            {filteredRequirements.length === 0 ? (
              <tr>
                <td colSpan={5} className={styles.empty}>
                  {search || filterClass ? 'Ничего не найдено' : (
                    <>
                      Нет занятий
                      <br />
                      <span style={{ fontSize: 'var(--font-size-xs)', fontStyle: 'normal' }}>
                        Загрузите данные из Excel или добавьте вручную
                      </span>
                    </>
                  )}
                </td>
              </tr>
            ) : (
              filteredRequirements.map((req) => (
                <tr key={req.id}>
                  <td className={styles.classCell}>
                    {req.classOrGroup}
                    {req.type === 'group' && req.parallelGroup && (
                      <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)', marginTop: 2 }}>
                        ↔ {req.parallelGroup}
                      </div>
                    )}
                  </td>
                  <td className={styles.nameCell}>{req.subject}</td>
                  <td className={styles.subjectsCell}>{req.teacher}</td>
                  <td className={styles.countCell}>{req.countPerWeek}</td>
                  <TableActions
                    onEdit={() => openEdit(req)}
                    onDelete={() => handleDelete(req)}
                  />
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className={styles.footer}>
        Всего: {filteredRequirements.length} занятий ({totalLessons} часов/нед)
      </div>

      {(editingReq || isAddingNew) && (
        <RequirementEditModal
          requirement={editingReq}
          lessonListId={selectedLessonListId}
          onClose={closeModal}
        />
      )}
      <Modal isOpen={listAction !== null} onClose={() => setListAction(null)} title={listAction === 'copy' ? 'Сохранить список как' : 'Переименовать список'} size="small">
        <div className={styles.toolbar}>
          <input autoFocus value={listName} onChange={event => setListName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void saveListName(); if (event.key === 'Escape') setListAction(null); }} placeholder="Название списка" />
          <Button variant="primary" size="small" disabled={!listName.trim()} onClick={() => void saveListName()}>Сохранить</Button>
          <Button variant="secondary" size="small" onClick={() => setListAction(null)}>Отмена</Button>
        </div>
      </Modal>
    </div>
  );
}
