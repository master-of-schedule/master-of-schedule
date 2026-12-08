"""Find exact, unique links from stale scheduled-lesson IDs to a selected list."""

from __future__ import annotations

from collections import defaultdict
from typing import Any


def _requirement_key(item: dict[str, Any], groups: dict[str, dict[str, Any]]):
    if item.get("type") == "class":
        class_name, group_name = item.get("classOrGroup"), None
    else:
        group_name = item.get("classOrGroup")
        group = groups.get(group_name)
        if not group:
            return None
        class_name = group.get("className")
    return (class_name, group_name, item.get("subject"), item.get("teacher"),
            item.get("teacher2"))


def _lesson_key(class_name: str, lesson: dict[str, Any],
                groups: dict[str, dict[str, Any]]):
    raw_group = lesson.get("group")
    group_name = None
    if raw_group:
        if not isinstance(raw_group, str):
            return None
        if raw_group in groups and groups[raw_group].get("className") == class_name:
            group_name = raw_group
        else:
            matches = [name for name, group in groups.items()
                       if group.get("className") == class_name
                       and group.get("index") == raw_group]
            if len(matches) != 1:
                return None
            group_name = matches[0]
    return (class_name, group_name, lesson.get("subject"), lesson.get("teacher"),
            lesson.get("teacher2"))


def requirement_matches_lesson(class_name: str, lesson: dict[str, Any],
                               requirement: dict[str, Any],
                               groups: list[dict[str, Any]]) -> bool:
    """Check the meaning of an existing ID against the actual scheduled lesson."""
    group_map = {item["name"]: item for item in groups}
    lesson_key = _lesson_key(class_name, lesson, group_map)
    return lesson_key is not None and lesson_key == _requirement_key(requirement, group_map)


def exact_requirement_match(class_name: str, lesson: dict[str, Any],
                            requirements: list[dict[str, Any]],
                            groups: list[dict[str, Any]]) -> str | None:
    """Return a requirement ID only if all identifying fields match uniquely.

    Matching a group uses the Groups table. No class-name or subject-name
    heuristic can grant parallel coexistence.
    """
    group_map = {item["name"]: item for item in groups}
    key = _lesson_key(class_name, lesson, group_map)
    if key is None:
        return None
    index = defaultdict(list)
    for requirement in requirements:
        index[_requirement_key(requirement, group_map)].append(requirement["id"])
    candidates = index.get(key, [])
    return candidates[0] if len(candidates) == 1 else None
