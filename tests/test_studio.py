"""Unit tests with a fake model: no engine, no network."""
import io
import json

from fastapi.testclient import TestClient
from PIL import Image

from mirage_studio.classroom import headcount, is_person
from mirage_studio.engine import Engine
from mirage_studio.server import create_app

RECORD = {
    "scene": {"setting": "classroom"},
    "objects": [
        {"id": 1, "name": "person", "bbox": [0, 0, 100, 100], "score": 0.8},
        {"id": 1, "name": "person", "bbox": [200, 0, 300, 100], "score": 0.4},
        {"id": 2, "name": "baseball player", "bbox": [400, 0, 500, 100], "score": 0.6},
        {"id": 3, "name": "chair", "bbox": [0, 500, 100, 600], "score": 0.9},
    ],
    "text": [],
    "relations": [],
}


class FakeModel:
    def __init__(self):
        self.calls = []

    def describe(self, image, **options):
        self.calls.append(options)
        out = dict(RECORD)
        if "form" in options:
            out["form"] = {k: {"value": None, "probabilities": {"-": 1.0}} for k in options["form"]}
        return out


def _png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (32, 24), (10, 20, 30)).save(buf, format="PNG")
    return buf.getvalue()


def _client():
    model = FakeModel()
    return TestClient(create_app(Engine(model), warm=False)), model


def test_is_person_handles_open_vocabulary_names():
    assert is_person("Person") and is_person("tennis player") and is_person("student")
    assert not is_person("chair") and not is_person("personal computer")


def test_headcount_counts_instances_not_entity_ids():
    hc = headcount(RECORD)
    assert hc["count"] == 3
    assert hc["low_confidence"] == 1
    assert hc["names"] == {"person": 2, "baseball player": 1}
    assert hc["indices"] == [0, 1, 2]
    assert headcount(RECORD, min_score=0.5)["count"] == 2


def test_describe_returns_timing_size_and_people():
    client, model = _client()
    with client:
        r = client.post("/api/describe", files={"image": ("a.png", _png(), "image/png")},
                        data={"options": json.dumps({"language": "de", "mask_format": "polygons", "max_objects": 500})})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["width"] == 32 and body["height"] == 24
    assert body["people"]["count"] == 3
    assert model.calls[-1] == {"language": "de", "mask_format": "polygons", "max_objects": 100}


def test_bad_options_are_rejected():
    client, _ = _client()
    with client:
        for opts in ({"language": "xx"}, {"mask_format": "bitmap"}, {"sections": ["nope"]}):
            r = client.post("/api/describe", files={"image": ("a.png", _png())}, data={"options": json.dumps(opts)})
            assert r.status_code == 400, opts
        r = client.post("/api/describe", files={"image": ("a.png", b"not an image")})
        assert r.status_code == 400


def test_extract_passes_form_through():
    client, model = _client()
    with client:
        form = {"lights": {"enum": ["on", "off"]}}
        r = client.post("/api/extract", files={"image": ("a.png", _png())}, data={"form": json.dumps(form)})
    assert r.status_code == 200
    assert "form" not in model.calls[-2] and model.calls[-1] == {"form": form}
    body = r.json()
    assert body["result"]["form"]["lights"]["value"] is None
    assert body["people"]["count"] == 3  # describe result is merged in
    assert set(body["timings"]) == {"describe_ms", "form_ms"}


def test_sample_route_blocks_path_traversal():
    client, _ = _client()
    with client:
        assert client.get("/samples/..%2Fpyproject.toml").status_code == 404
        assert client.get("/api/info").json()["languages"]["en"] == "English"
