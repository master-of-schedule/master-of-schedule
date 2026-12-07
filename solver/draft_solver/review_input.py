"""Private, read-only review of a selected source version against its list."""

from __future__ import annotations

from collections import defaultdict
from typing import Any

from .reconcile import exact_requirement_match


def _lesson_word(count: int) -> str:
    if count % 10 == 1 and count % 100 != 11:
        return "урок"
    if count % 10 in (2, 3, 4) and count % 100 not in (12, 13, 14):
        return "урока"
    return "уроков"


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
    for class_name, days in version["schedule"].items():
        for day, periods in days.items():
            for period, cell in periods.items():
                for lesson in cell.get("lessons", []):
                    rid = lesson.get("requirementId")
                    recovered = False
                    if rid not in selected:
                        rid = exact_requirement_match(class_name, lesson, requirements, export["groups"])
                        recovered = bool(rid)
                    entry = {"sourceLessonId": lesson.get("id"), "className": class_name,
                             "day": day, "period": int(period), "room": lesson.get("room")}
                    if rid is None:
                        unmatched.append(entry)
                    else:
                        placed[rid].append(entry)
                        if recovered:
                            reconciled.append({"sourceLessonId": lesson.get("id"),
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
                                     "groupRecordPartner": group.get("parallelGroup") if group else None,
                                     "partnerRecordPartner": partner.get("parallelGroup") if partner else None,
                                     "declaredPartnerRecordPartner": groups.get(
                                         item.get("parallelGroup"), {}).get("parallelGroup")})
    transfers = []
    keys = {(item["subject"], item["teacher"]) for item in missing + surplus}
    for subject, teacher in keys:
        outgoing = [item for item in surplus if item["subject"] == subject
                    and item["teacher"] == teacher and item["type"] == "class"]
        incoming = [item for item in missing if item["subject"] == subject
                    and item["teacher"] == teacher and item["type"] == "class"]
        if (len(outgoing) == len(incoming) == 1
                and outgoing[0]["difference"] == incoming[0]["difference"]):
            transfers.append({"subject": subject, "teacher": teacher,
                              "fromClass": outgoing[0]["classOrGroup"],
                              "toClass": incoming[0]["classOrGroup"],
                              "count": incoming[0]["difference"]})
    return {"lessonListId": lesson_list_id, "versionId": version_id,
            "requiredOccurrences": sum(item["countPerWeek"] for item in requirements),
            "reconciledCount": len(reconciled), "reconciliations": reconciled,
            "missingCount": sum(item["difference"] for item in missing),
            "missing": missing,
            "surplusCount": sum(item["difference"] for item in surplus),
            "surplus": surplus,
            "possibleTransfers": sorted(transfers, key=lambda item: (item["subject"],
                                                                       item["fromClass"])),
            "unmatchedCount": len(unmatched), "unmatched": unmatched,
            "groupIssues": group_issues}


def render_review_markdown(review: dict[str, Any], rule_review: dict[str, Any]) -> str:
    lines = ["# Проверка исходных данных для черновика", "",
             f"Требуется занятий: {review['requiredOccurrences']}",
             f"Однозначно сопоставлены старые связи: {review['reconciledCount']}",
             f"Остаётся поставить: {review['missingCount']}",
             f"Сверх списка: {review['surplusCount']}",
             f"Без соответствия списку: {review['unmatchedCount']}",
             f"Неверных связей групп: {len(review['groupIssues'])}", "",
             "## Занятия сверх списка", ""]
    if not review["surplus"]:
        lines.append("Нет.")
    for item in review["surplus"]:
        lines.append(f"- {item['classOrGroup']} — {item['subject']}, {item['teacher']}: "
                     f"в списке {item['required']}, в сетке {item['placed']}.")
        for lesson in item["placements"]:
            lines.append(f"  - {lesson['day']}, урок {lesson['period']}, "
                         f"кабинет {lesson['room']}; ID {lesson['sourceLessonId']}")
    lines.extend(["", "## Занятия, которые составитель должен добавить", ""])
    if not review["missing"]:
        lines.append("Нет.")
    for item in review["missing"]:
        lines.append(f"- {item['classOrGroup']} — {item['subject']}, {item['teacher']}: "
                     f"добавить {item['difference']}.")
    lines.extend(["", "## Возможные переносы между классами", ""])
    if not review["possibleTransfers"]:
        lines.append("Однозначных предложений нет.")
    for item in review["possibleTransfers"]:
        lines.append(f"- {item['subject']}, {item['teacher']}: "
                     f"{item['count']} {_lesson_word(item['count'])} "
                     f"из {item['fromClass']} в {item['toClass']}. "
                     "Это предположение по совпадению предмета и учителя, не автоматическая правка.")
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
    lines.extend(["", "## Отличия новых правил от файла РШР", "",
                  f"- Новые запреты затрагивают {len(rule_review['teacherBanChanges'])} учителей "
                  f"и добавляют {rule_review['addedTeacherBanPeriods']} "
                  f"{_lesson_word(rule_review['addedTeacherBanPeriods'])}; "
                  f"снимают {rule_review['removedTeacherBanPeriods']}.",
                  "- Учителя с изменёнными запретами: "
                  + ", ".join(rule_review["teacherBanChanges"]).rstrip(".") + ".",
                  f"- В таблице не указаны дополнительные правила для "
                  f"{rule_review['gradeSubjectsWithoutTableRules']} сочетаний параллели и предмета; "
                  f"для {rule_review['gradeSubjectsStillEmpty']} из них создана явная "
                  "пустая запись, для остальных применены отдельно согласованные правила.",
                  f"- Кабинетов с отметкой «нет» в обязательном предмете: "
                  f"{len(rule_review['manualOnlyRooms'])}. "
                  "Пока они сохраняют уже стоящие занятия, но не выбираются для новых. "
                  "Толкование нужно подтвердить.",
                  f"- Свободная запись предпочитаемых кабинетов у "
                  f"{len(rule_review.get('unresolvedTeacherRoomPreferences', []))} учителей "
                  "пока сохранена как текст и не влияет на подбор кабинета.", ""])
    for item in rule_review.get("unresolvedTeacherRoomPreferences", []):
        lines.append(f"  - {item['teacher']}: {item['text']}")
    lines.extend(["",
                  "## Решение для согласования", "",
                  "Подтвердить, какие именно лишние занятия убрать из сетки либо исправить "
                  "их недельное количество в списке. Уточнить правильную пару для указанной "
                  "группы. Новые запреты учителей нужно перенести в данные РШР перед принятием "
                  "результата. Для кабинетов с «нет» подтвердить, что составитель не должен "
                  "выбирать их для новых занятий. Уточнить свободные записи кабинетов "
                  "до оптимизации предпочтений.", ""])
    return "\n".join(lines)
