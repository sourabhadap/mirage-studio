"""FastAPI app: serves the studio UI and runs Mirage on uploaded frames."""
from __future__ import annotations

import json
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .classroom import CLASSROOM_FORM, headcount
from .engine import LANGUAGES, MASK_FORMATS, SECTIONS, Engine, decode

log = logging.getLogger("mirage_studio")
ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
SAMPLES = ROOT / "samples"
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp"}


def _options(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        opts = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise HTTPException(400, f"options is not JSON: {exc}") from exc
    if not isinstance(opts, dict):
        raise HTTPException(400, "options must be an object")
    out: dict[str, Any] = {}
    if (lang := opts.get("language")) and lang != "en":
        if lang not in LANGUAGES:
            raise HTTPException(400, f"unsupported language {lang}")
        out["language"] = lang
    if (fmt := opts.get("mask_format")) is not None:
        if fmt not in MASK_FORMATS:
            raise HTTPException(400, f"mask_format must be one of {MASK_FORMATS}")
        out["mask_format"] = fmt
    if (sections := opts.get("sections")) is not None:
        bad = [s for s in sections if s not in SECTIONS]
        if bad:
            raise HTTPException(400, f"unknown sections {bad}")
        out["sections"] = list(sections)
    for key, lo, hi in (("conf", 0.0, 1.0), ("text_conf", 0.0, 1.0)):
        if opts.get(key) is not None:
            out[key] = min(hi, max(lo, float(opts[key])))
    for key, lo, hi in (("max_objects", 1, 100), ("max_text_lines", 0, 100)):
        if opts.get(key) is not None:
            out[key] = int(min(hi, max(lo, int(opts[key]))))
    if kw := opts.get("keywords"):
        out["keywords"] = [str(k) for k in kw if str(k).strip()][:20] or None
    return out


def create_app(engine: Engine | None = None, warm: bool = True) -> FastAPI:
    engine = engine or Engine()

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        engine.load()
        if warm:
            ms = await run_in_threadpool(engine.warmup)
            log.info("mirage warm in %.0f ms", ms)
        yield

    app = FastAPI(title="Mirage Studio", lifespan=lifespan)

    async def _run(image: UploadFile, form: dict | None = None, **opts: Any) -> dict:
        data = await image.read()
        if not data:
            raise HTTPException(400, "empty image")
        try:
            img = decode(data)
        except Exception as exc:  # PIL raises many types for bad input
            raise HTTPException(400, f"could not read image: {exc}") from exc
        try:
            timed = await run_in_threadpool(engine.run, img, **opts)
            result = dict(timed.result)
            timings = {"describe_ms": timed.infer_ms}
            if form is not None:
                # A form call returns only the form, so run it after describe and merge.
                filled = await run_in_threadpool(engine.run, img, form=form)
                result["form"] = filled.result.get("form", {})
                timings["form_ms"] = filled.infer_ms
        except (RuntimeError, ValueError) as exc:
            raise HTTPException(422, str(exc)) from exc
        return {
            "result": result,
            "infer_ms": round(sum(timings.values()), 1),
            "timings": timings,
            "width": timed.width,
            "height": timed.height,
            "people": headcount(result),
        }

    @app.get("/api/info")
    def info() -> dict:
        return {**engine.info(), "classroom_form": CLASSROOM_FORM}

    @app.post("/api/describe")
    async def describe(
        image: Annotated[UploadFile, File()], options: Annotated[str | None, Form()] = None
    ) -> dict:
        return await _run(image, **_options(options))

    @app.post("/api/extract")
    async def extract(
        image: Annotated[UploadFile, File()],
        form: Annotated[str, Form()],
        options: Annotated[str | None, Form()] = None,
    ) -> dict:
        try:
            schema = json.loads(form)
        except json.JSONDecodeError as exc:
            raise HTTPException(400, f"form is not JSON: {exc}") from exc
        if not isinstance(schema, dict) or not schema:
            raise HTTPException(400, "form must be a non-empty object of fields")
        return await _run(image, form=schema, **_options(options))

    @app.get("/api/samples")
    def samples() -> list[str]:
        if not SAMPLES.is_dir():
            return []
        return sorted(p.name for p in SAMPLES.iterdir() if p.suffix.lower() in IMAGE_EXT)

    @app.get("/samples/{name}")
    def sample(name: str) -> FileResponse:
        path = (SAMPLES / name).resolve()
        if path.parent != SAMPLES.resolve() or not path.is_file():
            raise HTTPException(404)
        return FileResponse(path)

    app.mount("/", StaticFiles(directory=WEB, html=True), name="web")
    return app
