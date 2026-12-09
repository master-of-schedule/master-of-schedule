"""Group-window rule matching the editor's paired-group check."""

from __future__ import annotations

from collections import defaultdict
from typing import Any


def find_group_gaps(job: dict[str, Any], placements: list[dict[str, Any]]) -> list[tuple[str, str, int]]:
    """Return (class, absent group, slot) for each paired-group window.

    A single group lesson creates a window for its paired group only when that
    group's children have a whole-class or own-group lesson both before and
    after it that day. Unrelated subject splits do not imply shared children.
    """
    occurrences = {item["id"]: item for item in job["occurrences"]}
    groups = {item["name"]: item for item in job["groups"]}
    own_classes = {item["name"] for item in job["classes"] if not item.get("isPartner")}
    by_slot: dict[tuple[str, int], list[str | None]] = defaultdict(list)
    for row in placements:
        lesson = occurrences[row["occurrenceId"]]
        if lesson["className"] in own_classes:
            by_slot[lesson["className"], row["slot"]].append(lesson["groupName"])

    gaps = []
    for (class_name, slot), present in by_slot.items():
        if len(present) != 1 or present[0] is None:
            continue
        group = groups.get(present[0])
        partner = group.get("parallelGroup") if group else None
        if not partner or groups.get(partner, {}).get("parallelGroup") != present[0]:
            continue

        def partner_has_lesson(other_slot: int) -> bool:
            return any(value is None or value == partner
                       for value in by_slot.get((class_name, other_slot), []))

        day_start = slot // 8 * 8
        if (any(partner_has_lesson(other) for other in range(day_start, slot))
                and any(partner_has_lesson(other) for other in range(slot + 1, day_start + 8))):
            gaps.append((class_name, partner, slot))
    return gaps
