"""Create the compact built-in example from the public OUT sample, preserving paired X/R."""
import hashlib
import json
import sys
import zlib
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from preview import LINES, OUT_LAG, WIDTH, downscale, load_index, read  # noqa: E402


def main():
    cv2.setNumThreads(4)
    index = load_index(ROOT / "data")
    gray, height, coord = [], [], []
    for frame in range(40, 56):
        if frame < 55:
            gray.append(downscale(read(index, "out", frame, "gray")[:, :WIDTH]))
        r = read(index, "out", frame, "R")[:, :WIDTH]
        x = read(index, "out", frame, "X")[:, :WIDTH]
        valid = (r > 0) & (r < 2400) & np.isfinite(x) & (x > -1000) & (x != -1)
        # Use the most central valid pixel in each 5x5 cell rather than blending foreground and background.
        yy, xx = np.mgrid[-2:3, -2:3]
        weight = 10 - (xx**2 + yy**2)
        scores = valid.reshape(LINES // 5, 5, WIDTH // 5, 5).transpose(0, 2, 1, 3) * weight
        best = scores.reshape(LINES // 5, WIDTH // 5, 25).argmax(axis=2)
        u = np.arange(WIDTH // 5)[None, :] * 5 + best % 5
        v = np.arange(LINES // 5)[:, None] * 5 + best // 5
        for target, source in [(height, r), (coord, x)]:
            target.append(np.where(valid[v, u], source[v, u], -1))
    crop = slice(OUT_LAG // 5, OUT_LAG // 5 + 15 * LINES // 5)
    image = np.vstack(gray)
    # First-order differences down the sensor columns improve deflate compression.
    raw = image.tobytes()
    for layer in (height, coord):
        vals = np.rint(np.vstack(layer)[crop] * 10).astype("<i2")
        vals[:, 1:] = np.diff(vals, axis=1)
        raw += vals.tobytes()
    package = zlib.compress(raw, 9)
    folder = ROOT / "assets"
    folder.mkdir(exist_ok=True)
    (folder / "bogie.bin").write_bytes(package)
    info = dict(width=image.shape[1], height=image.shape[0], sha256=hashlib.sha256(package).hexdigest())
    (folder / "bogie.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    print(info, len(package))


if __name__ == "__main__":
    main()
