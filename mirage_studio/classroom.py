"""Classroom lens: pure functions that turn a Mirage record into a headcount.

Mirage names objects open-vocabulary, so a person may come back as "man",
"student", "baseball player" and so on. We count instances (array entries),
not entity ids: eleven chairs share one id.
"""
from __future__ import annotations

PERSON_WORDS = {
    "person", "people", "man", "woman", "boy", "girl", "child", "kid", "student",
    "teacher", "adult", "player", "baseball player", "tennis player", "skier",
    "pedestrian", "human", "lady", "gentleman", "worker", "crowd", "spectator", "audience",
    "fan", "catcher", "umpire", "pitcher", "batter", "athlete", "driver", "passenger", "rider",
}

CLASSROOM_FORM = {
    "people_count": {"type": "integer", "minimum": 0, "maximum": 40},
    "activity": {"enum": ["lecture", "group work", "exam", "empty room"]},
    "board_has_writing": {"enum": ["yes", "no"]},
    "lights": {"enum": ["on", "off"]},
}


def is_person(name: str) -> bool:
    n = name.strip().lower()
    return n in PERSON_WORDS or n.endswith((" player", "person"))


def headcount(record: dict, min_score: float = 0.0) -> dict:
    objects = record.get("objects", [])
    indices = [
        i for i, o in enumerate(objects)
        if is_person(o.get("name", "")) and o.get("score", 1.0) >= min_score
    ]
    people = [objects[i] for i in indices]
    scores = [o["score"] for o in people if "score" in o]
    names: dict[str, int] = {}
    for o in people:
        names[o["name"]] = names.get(o["name"], 0) + 1
    return {
        "count": len(people),
        "mean_score": round(sum(scores) / len(scores), 3) if scores else None,
        "low_confidence": sum(1 for s in scores if s < 0.5),
        "names": names,
        "indices": indices,
    }
