"""Download a few COCO val2017 photos (CC BY 4.0) into samples/. Not committed."""
from pathlib import Path
from urllib.request import urlretrieve

SAMPLES = {
    "street-stop-sign.jpg": "000000000724",
    "living-room.jpg": "000000000139",
    "two-cats.jpg": "000000039769",
    "city-bus.jpg": "000000005037",
    "baseball.jpg": "000000002153",
    "skier.jpg": "000000000785",
    "bedroom.jpg": "000000000632",
    "ballpark-crowd.jpg": "000000006471",
}

out = Path(__file__).resolve().parent.parent / "samples"
out.mkdir(exist_ok=True)
for name, coco_id in SAMPLES.items():
    dest = out / name
    if not dest.exists():
        urlretrieve(f"http://images.cocodataset.org/val2017/{coco_id}.jpg", dest)
        print("fetched", name)
print(f"{len(SAMPLES)} samples in {out}")
