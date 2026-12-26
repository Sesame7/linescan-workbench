"""Rebuild the local feature map used for comparing the two verified LR passes."""
import json
import sys
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from preview import SHRINK, fit, gray_scan, load_index, tie_points  # noqa: E402


def main():
    cv2.setNumThreads(5)
    index = load_index(ROOT / "data")
    a, b = (gray_scan(index, direction) for direction in ("out", "in"))
    points = tie_points(a, b)
    width = a.shape[1]
    grid = np.linspace(0, width - 1, 2021)
    dx, dy = np.array([fit(points, c) for c in grid]).T
    dy = cv2.GaussianBlur(dy.reshape(-1, 1), (1, 25), 4).ravel()
    if np.min(np.diff(grid + dx)) <= 0:
        raise ValueError("Non-monotonic displacement")
    # Values are raw sample displacements in hundredths of a pixel.
    samples = np.rint(np.column_stack([dx, dy]) * SHRINK * 100).astype(int).tolist()
    mapping = {
        "shrink": SHRINK,
        "length": int(width * SHRINK),
        "samples": samples,
    }
    target = ROOT / "assets" / "registration.json"
    target.write_text(json.dumps(mapping, separators=(",", ":")) + "\n", encoding="utf-8")
    print(len(points), "landmarks,", len(samples), "positions,", target.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
