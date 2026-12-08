"""Thin wrapper around cactus.Mirage: one model per process, timed calls."""
from __future__ import annotations

import io
import os
import threading
import time
from dataclasses import dataclass
from typing import Any, Protocol

from PIL import Image, ImageOps

# Codes the engine accepted when probed (Mirage describes in seven languages).
LANGUAGES = {
    "en": "English",
    "de": "Deutsch",
    "fr": "Français",
    "es": "Español",
    "it": "Italiano",
    "nl": "Nederlands",
    "pl": "Polski",
}
MASK_FORMATS = ("polygons", "largest", "merged")
SECTIONS = ("scene", "objects", "regions", "text", "relations", "events", "reasoning")


class VisionModel(Protocol):
    def describe(self, image: Any, **options: Any) -> dict: ...


@dataclass(frozen=True)
class Timed:
    result: dict
    infer_ms: float
    width: int
    height: int


def decode(data: bytes, max_side: int = 1280) -> Image.Image:
    """Decode upload bytes to RGB, honouring EXIF rotation, capped in size."""
    with Image.open(io.BytesIO(data)) as opened:
        img = ImageOps.exif_transpose(opened).convert("RGB")
    if max(img.size) > max_side:
        img.thumbnail((max_side, max_side))
    return img


class Engine:
    """Owns the single Mirage instance. The native engine is serialized anyway;
    the lock keeps timing honest and makes the queueing explicit."""

    def __init__(self, model: VisionModel | None = None) -> None:
        self._model = model
        self._lock = threading.Lock()
        self.weights_path: str | None = None

    def load(self) -> None:
        if self._model is None:
            os.environ.setdefault("CACTUS_TELEMETRY", "0")
            import cactus

            mirage = cactus.Mirage()
            self.weights_path = mirage.weights
            self._model = mirage

    @property
    def model(self) -> VisionModel:
        if self._model is None:
            self.load()
        assert self._model is not None
        return self._model

    def run(self, img: Image.Image, **options: Any) -> Timed:
        clean = {k: v for k, v in options.items() if v is not None}
        with self._lock:
            start = time.perf_counter()
            result = self.model.describe(img, **clean)
            ms = (time.perf_counter() - start) * 1000
        return Timed(result=result, infer_ms=round(ms, 1), width=img.width, height=img.height)

    def warmup(self) -> float:
        img = Image.new("RGB", (64, 64), (128, 128, 128))
        return self.run(img).infer_ms

    def info(self) -> dict:
        size = None
        if self.weights_path and os.path.exists(self.weights_path):
            size = os.path.getsize(self.weights_path)
        try:
            import cactus

            version = getattr(cactus, "__version__", None)
        except ImportError:
            version = None
        return {
            "runtime": f"cactus-compute {version}" if version else "unknown",
            "weights_bytes": size,
            "languages": LANGUAGES,
            "mask_formats": list(MASK_FORMATS),
            "sections": list(SECTIONS),
        }
