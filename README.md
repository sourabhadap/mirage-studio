# Mirage Studio

A local web app that shows what [Cactus Mirage](https://huggingface.co/Cactus-Compute/mirage) can do. Mirage is a 51M-parameter vision model stored as a 21.6 MB, mostly 2-bit `.cact` file. Everything runs on this machine through the Cactus engine. No image leaves the laptop.

One Mirage call returns one JSON record with:

| Capability | What the studio shows |
|---|---|
| Scene description | setting, lighting, surface, weather, time of day… (keys vary per image) |
| Open-vocabulary detection | boxes, scores, attributes (colour, shape, state), position, entity ids |
| Instance segmentation | polygon masks (`polygons` / `largest` / `merged`) |
| OCR | Latin-script text lines with boxes and scores |
| Relations and events | scene graph: `dog on blanket`, `baseball player holding baseball bat`, `swinging` |
| Reasoning trace | short generated trace, split into steps |
| Forms (`extract`) | typed answers: enum, bounded integer, short string, each with probabilities |
| 7 languages | en, de, fr, es, it, nl, pl |

## Run

```bash
./run.sh
```

Then open http://127.0.0.1:8765. The first run creates `.venv` (Python 3.12), installs `cactus-compute`, downloads the engine (`libcactus.dylib`) and `mirage.cact` into `~/.cache/cactus/`, and fetches eight COCO val2017 sample photos (CC BY 4.0) into `samples/`. Telemetry is off (`CACTUS_TELEMETRY=0`).

Live camera: browsers only give camera access to `localhost` / `127.0.0.1` pages. Open the URL in Chrome or Safari and allow the camera.

## Using it

- **Explore**: pick a sample, drop or paste an image, or start the live camera. Toggle masks, boxes, labels, OCR and relation arrows. The min-score slider filters on the client. Hover an entity in *Objects* to isolate it; click it to hide it.
- **Forms**: edit a JSON schema or pick a preset, then *Fill form*. Each field shows the chosen value and the full probability spread, including the "blank" option (`-`).
- **Classroom**: a headcount from person-like detections, a form estimate of the count, and room state (activity, board writing, lights). In live mode it plots latency, people in frame and label stability (Jaccard overlap of label sets between consecutive frames).
- **Model settings**: language, mask format, max objects, engine confidence, keyword hints.

## Layout

```
mirage_studio/engine.py     one Mirage instance, timed and locked
mirage_studio/classroom.py  pure headcount logic (open-vocabulary person names)
mirage_studio/server.py     FastAPI: /api/describe, /api/extract, /api/info, samples, static UI
web/                        index.html, styles.css, app.js (no build step)
scripts/fetch_samples.py    sample photos (git-ignored)
tests/                      fake-model tests, no engine or network
```

`/api/extract` runs `describe` and then the form. The form call returns only `form`, so the two results are merged and both timings are reported. The live loop keeps one request in flight and always sends the newest frame, so requests never pile up.

```bash
.venv/bin/ruff check . && .venv/bin/python -m pytest -q
```

## What we measured (M1 Pro, cactus-compute 4.3.1)

- **Speed**: 155–280 ms per `describe` on 375–640 px images once warm. The first call takes about 1.1 s. A form adds 60–130 ms.
- **Output conventions**: `bbox` is `[x1, y1, x2, y2]` on a 0–1000 scale per axis. A mask is a flat `[x, y, …]` polygon on the same scale, or a list of polygons with `polygons`. `id` is an *entity* id: 11 chairs share one id, so count array entries, not ids.
- **Detection**: good on big, obvious things. Labels are open vocabulary and sometimes wrong: two cats came back as `dog` and a mirrored STOP sign was read as `dO1S`.
- **People**: names vary (`person`, `spectator`, `catcher`, `baseball player`…), so person matching needs a list of synonyms. Counts: skier 1 of 1, baseball diamond 2 of 4, ballpark 18 boxes including the crowd in the stands (umpire missed). Person scores are mostly 0.3–0.8. Nothing tested here is as dense as a classroom (30–40 small, partly hidden people), and the encoder sees the image as a 16×16 grid at 512 px, so classroom-scale counting is unproven.
- **Forms**: produce typed answers, but the answers are weak. `how_many` cats was 0 for a photo with two cats, and `activity` was often left blank. This matches the BetterStack video review.
- **`nms`** takes only `true`/`false`. **Unsupported languages** (ja, ko, hi, sv, tr…) raise an error.
