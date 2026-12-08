"""Private, read-only review of a selected source version against its list."""

from __future__ import annotations

from collections import defaultdict
import re
from typing import Any

from .reconcile import exact_requirement_match, requirement_matches_lesson


def _period_word(count: int) -> str:
    if count % 10 == 1 and count % 100 != 11:
        return "учебный период"
    if count % 10 in (2, 3, 4) and count % 100 not in (12, 13, 14):
        return "учебных периода"
    return "учебных периодов"


def _spacing_key(value: str) -> str:
    """Find likely spacing typos for review only; never use this to link groups."""
    return re.sub(r"\s+(?=\()", "", value)


def review_source(export: dict[str, Any], lesson_list_id: str,
                  version_id: str) -> dict[str, Any]:
    requirements = [item for item in export["lessonRequirements"]
                    if item.get("lessonListId") == lesson_list_id]
    selected = {item["id"]: item for item in requirements}
    version = next((item for item in export["scheduleVersions"] if item["id"] == version_id),
                   None)
    if version is None:
        raise ValueError("Source version ID was not found.")
    if version.get("lessonListId") != lesson_list_id:
        raise ValueError("Source version belongs to a different lesson list.")
    groups = {item["name"]: item for item in export["groups"]}
    placed = defaultdict(list)
    reconciled = []
    unmatched = []
    invalid_selected_ids = []
    for class_name, days in version["schedule"].items():
        for day, periods in days.items():
            for period, cell in periods.items():
                for lesson in cell.get("lessons", []):
                    original_rid = lesson.get("requirementId")
                    rid = original_rid
                    recovered = False
                    invalid_selected = rid in selected and not requirement_matches_lesson(
                        class_name, lesson, selected[rid], export["groups"])
                    if rid not in selected or invalid_selected:
                        rid = exact_requirement_match(class_name, lesson, requirements, export["groups"])
                        recovered = bool(rid)
                    entry = {"sourceLessonId": lesson.get("id"), "className": class_name,
                             "day": day, "period": int(period), "room": lesson.get("room")}
                    if invalid_selected:
                        invalid_selected_ids.append({**entry, "oldRequirementId": original_rid,
                                                     "oldRequirementClassOrGroup": selected[
                                                         original_rid]["classOrGroup"],
                                                     "matchedRequirementId": rid,
                                                     "matchedRequirementClassOrGroup": selected[
                                                         rid]["classOrGroup"] if rid else None})
                    if rid is None:
                        unmatched.append(entry)
                    else:
                        placed[rid].append(entry)
                        if recovered:
                            reconciled.append({"sourceLessonId": lesson.get("id"),
                                               "oldRequirementId": original_rid,
                                               "requirementId": rid})
    missing = []
    surplus = []
    group_issues = []
    for item in requirements:
        rid = item["id"]
        count = item["countPerWeek"]
        actual = len(placed[rid])
        descriptor = {"requirementId": rid, "classOrGroup": item["classOrGroup"],
                      "subject": item["subject"], "teacher": item["teacher"],
                      "type": item["type"], "required": count, "placed": actual}
        if actual < count:
            missing.append({**descriptor, "difference": count - actual})
        elif actual > count:
            surplus.append({**descriptor, "difference": actual - count,
                            "placements": placed[rid]})
        if item["type"] == "group":
            name = item["classOrGroup"]
            group = groups.get(name)
            partner = groups.get(group.get("parallelGroup")) if group else None
            if (not group or not partner or partner.get("parallelGroup") != name
                    or group.get("className") != partner.get("className")):
                group_issues.append({**descriptor,
                                     "requirementPartner": item.get("parallelGroup"),
                                     "groupRecordPresent": bool(group),
                                     "similarGroupNames": sorted(candidate for candidate in groups
                                                                  if candidate != name and
                                                                  _spacing_key(candidate) == _spacing_key(name)),
                                     "groupRecordPartner": group.get("parallelGroup") if group else None,
                                     "partnerRecordPartner": partner.get("parallelGroup") if partner else None,
                                     "declaredPartnerRecordPartner": groups.get(
                                         item.get("parallelGroup"), {}).get("parallelGroup")})
    return {"lessonListId": lesson_list_id, "lessonListName": next(
                (item.get("name") for item in export["lessonLists"]
                 if item.get("id") == lesson_list_id), None),
            "versionId": version_id, "versionName": version.get("name"),
            "versionType": version.get("type"),
            "requiredOccurrences": sum(item["countPerWeek"] for item in requirements),
            "reconciledCount": len(reconciled), "reconciliations": reconciled,
            "invalidSelectedIdCount": len(invalid_selected_ids),
            "invalidSelectedIds": invalid_selected_ids,
            "missingCount": sum(item["difference"] for item in missing),
            "missing": missing,
            "surplusCount": sum(item["difference"] for item in surplus),
            "surplus": surplus,
            "unmatchedCount": len(unmatched), "unmatched": unmatched,
            "groupIssues": group_issues}


def render_review_markdown(review: dict[str, Any], rule_review: dict[str, Any]) -> str:
    lines = ["# Проверка исходных данных для черновика", "",
             f"Список занятий: {review['lessonListName']}",
             f"Проверяемая сетка: {review['versionName']} ({review['versionType']})", "",
             f"Требуется занятий: {review['requiredOccurrences']}",
             f"Однозначно восстановлены связи: {review['reconciledCount']}",
             f"Ссылок, не совпадающих с содержимым урока: {review['invalidSelectedIdCount']}",
             f"Пока не сопоставлены с исходной сеткой: {review['missingCount']}",
             f"Сверх списка: {review['surplusCount']}",
             f"Без соответствия списку: {review['unmatchedCount']}",
             f"Неверных связей групп: {len(review['groupIssues'])}", "",
             "## Некорректные сохранённые ссылки уроков", ""]
    if not review["invalidSelectedIds"]:
        lines.append("Нет.")
    for item in review["invalidSelectedIds"]:
        target = item["matchedRequirementClassOrGroup"] or "точного совпадения пока нет"
        lines.append(f"- {item['className']}, {item['day']}, урок {item['period']}: "
                     f"ссылка на «{item['oldRequirementClassOrGroup']}», "
                     f"по содержимому — «{target}».")
    lines.extend(["", "## Занятия сверх списка", ""])
    if not review["surplus"]:
        lines.append("Нет.")
    for item in review["surplus"]:
        lines.append(f"- {item['classOrGroup']} — {item['subject']}, {item['teacher']}: "
                     f"в списке {item['required']}, в сетке {item['placed']}.")
        for lesson in item["placements"]:
            lines.append(f"  - {lesson['day']}, урок {lesson['period']}, "
                         f"кабинет {lesson['room']}; ID {lesson['sourceLessonId']}")
    lines.extend(["", "## Занятия без подтверждённой постановки", ""])
    if not review["missing"]:
        lines.append("Нет.")
    for item in review["missing"]:
        lines.append(f"- {item['classOrGroup']} — {item['subject']}, {item['teacher']}: "
                     f"по списку {item['required']}, подтверждено {item['placed']}; "
                     f"разница {item['difference']}. Сначала проверить ссылки и названия групп.")
    lines.extend(["", "## Связи групп", ""])
    if not review["groupIssues"]:
        lines.append("Ошибок нет.")
    for item in review["groupIssues"]:
        lines.append(f"- {item['classOrGroup']} — {item['subject']}: "
                     f"пара в занятии «{item['requirementPartner']}», "
                     f"запись группы {'есть' if item['groupRecordPresent'] else 'отсутствует'}, "
                     f"пара в таблице групп "
                     f"«{item['groupRecordPartner'] or 'не указана'}», "
                     f"а указанная пара сейчас связана с «{item['declaredPartnerRecordPartner']}».")
        if item["similarGroupNames"]:
            lines.append("  - Похожие записи, отличающиеся пробелами: "
                         + ", ".join(f"«{name}»" for name in item["similarGroupNames"]) + ". "
                         "Проверьте написание в списке занятий; совпадение не применяется автоматически.")
    lines.extend(["", "## Отличия новых правил от файла РШР", "",
                  f"- Новые запреты затрагивают {len(rule_review['teacherBanChanges'])} учителей "
                  f"и добавляют {rule_review['addedTeacherBanPeriods']} "
                  f"{_period_word(rule_review['addedTeacherBanPeriods'])}; "
                  f"снимают {rule_review['removedTeacherBanPeriods']}.",
                  "- Учителя с изменёнными запретами: "
                  + ", ".join(rule_review["teacherBanChanges"]).rstrip(".") + ".",
                  f"- В таблице не указаны дополнительные правила для "
                  f"{rule_review['gradeSubjectsWithoutTableRules']} сочетаний параллели и предмета; "
                  f"для {rule_review['gradeSubjectsStillEmpty']} из них создана явная "
                  "пустая запись, для остальных применены отдельно согласованные правила.",
                  f"- Кабинетов с отметкой «нет» в обязательном предмете: "
                  f"{len(rule_review['manualOnlyRooms'])}. "
                  "Уже стоящие занятия партнёрских классов сохраняются; "
                  "новые занятия туда не назначаются.",
                  f"- Свободная запись предпочитаемых кабинетов у "
                  f"{len(rule_review.get('unresolvedTeacherRoomPreferences', []))} учителей "
                  "пока сохранена как текст и не влияет на подбор кабинета.", ""])
    for item in rule_review.get("unresolvedTeacherRoomPreferences", []):
        lines.append(f"  - {item['teacher']}: {item['text']}")
    decisions = ["Список занятий задаёт точное количество уроков каждого класса."]
    if review["surplusCount"]:
        decisions.append("Если брать проверяемую сетку за исходную, выбрать, какие конкретно "
                         "лишние уроки убрать; недостающие составитель добавит по списку.")
    if review["groupIssues"]:
        decisions.append("Исправить точные названия групп в данных РШР.")
    if rule_review["teacherBanChanges"]:
        decisions.append("Новые запреты учителей нужно перенести в данные РШР "
                         "перед принятием результата.")
    if rule_review.get("unresolvedTeacherRoomPreferences"):
        decisions.append("Уточнить свободные записи кабинетов до оптимизации предпочтений.")
    lines.extend(["", "## Решение для согласования", "", " ".join(decisions), ""])
    return "\n".join(lines)
