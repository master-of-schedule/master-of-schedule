"""Result metadata and atomic checkpoints shared by the companion entry points."""

import json
import os
from pathlib import Path


def result_metadata(job):
    return {"format": "rshr-draft-result", "version": 1,
            **{key: job[key] for key in ("sourceFingerprint", "lessonListId",
                                        "sourceVersionId", "mode", "reconciliations")}}


def checkpoint_writer(directory: Path, metadata: dict):
    directory.mkdir()
    temporary = directory / "best.tmp"
    destination = directory / "best.json"

    def save(candidate):
        try:
            with temporary.open("x", encoding="utf-8") as output:
                json.dump({**metadata, **candidate}, output, ensure_ascii=False, indent=2)
                output.write("\n")
                output.flush()
                os.fsync(output.fileno())
            temporary.replace(destination)
        finally:
            temporary.unlink(missing_ok=True)

    return save
