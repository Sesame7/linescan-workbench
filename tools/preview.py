"""Build the self-contained two-pass LR preview from the public archives."""

import argparse
import base64
import json
from pathlib import Path

import cv2
import numpy as np
from restore import ROOT, require_digest, rows

# The two scans in this release have equal nominal coverage and opposite order.
LINES = 950
WIDTH = 3600
SHRINK = 5
STEP = LINES // SHRINK
OUT_LAG = 795
SAMPLE = 15
GAMMA_LUT = np.rint(
    np.interp(
        np.arange(256),
        [0, 3, 8, 15, 32, 56, 90, 128, 190, 255],
        [3, 12, 24, 43, 76, 113, 157, 190, 227, 255],
    )
).astype(np.uint8)


def load_index(base):
    index = {}
    for row in rows("files.csv"):
        index[row["direction"], int(row["frame"]), row["channel"]] = (base / row["path"], row)
    return index


def read(index, direction, n, channel):
    path, rec = index[direction, n, channel]
    require_digest(path, rec)
    a = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_UNCHANGED)
    dtype = np.uint8 if channel == "gray" else np.float32
    if a is None or a.dtype != dtype or a.shape != (LINES, 4096):
        raise ValueError(f"Unexpected frame: {path.name}")
    return a


def downscale(a):
    return cv2.resize(a, (WIDTH // SHRINK, STEP), interpolation=cv2.INTER_AREA)


def gray_scan(index, direction):
    start = 32 if direction == "out" else 52
    blocks = [
        downscale(read(index, direction, i, "gray")[:, :WIDTH]) for i in range(start, start + 101)
    ]
    a = np.vstack(blocks).T
    if direction == "in":
        a = a[:, ::-1]
    return cv2.LUT(np.ascontiguousarray(a), GAMMA_LUT)


def tie_points(a, b):
    """Estimate local correspondence within the scan window, rejecting distant repeats."""
    det = cv2.SIFT_create(contrastThreshold=0.024)
    matches = []
    for start in range(0, a.shape[1], 4 * STEP):
        lo = max(0, start - 2 * STEP)
        end = min(a.shape[1], start + 4 * STEP)
        kp, des = det.detectAndCompute(a[:670, start:end], None)
        kq, ref = det.detectAndCompute(b[:670, lo : end + 2 * STEP], None)
        if des is None or ref is None or len(ref) < 2:
            continue
        for m, other in cv2.BFMatcher().knnMatch(des, ref, k=2):
            if m.distance >= 0.72 * other.distance:
                continue
            x, y = kp[m.queryIdx].pt
            u, v = kq[m.trainIdx].pt
            dx, dy = u + lo - x - start, v - y
            if abs(dx) < 1.6 * STEP and abs(dy) < 6:
                matches.append((x + start, dx, dy))
    if len(matches) < 100:
        raise ValueError("Too few landmarks for registration")
    return np.array(sorted(matches))


def fit(points, center):
    """Robust line fit for scan displacement, with vertical median correction."""
    x, dx, dy = points.T
    dist = np.abs(x - center)
    radius = max(0.13 * STEP, np.partition(dist, 32)[32])
    near = dist <= radius
    x = x[near] - center
    dx, dy = dx[near], dy[near]
    md = np.median(dx)
    keep = np.abs(dx - md) < 0.18 * STEP
    if keep.sum() < 6:
        return md, np.median(dy)
    for _ in range(3):
        slope, offset = np.polyfit(x[keep], dx[keep], 1)
        residual = abs(dx - (slope * x + offset))
        keep = residual < max(1.1, 2.5 * np.median(residual[keep]))
        if keep.sum() < 5:
            break
    return offset, np.median(dy[keep] if keep.any() else dy)


def align(a, b):
    points = tie_points(a, b)
    width = a.shape[1]
    grid = np.linspace(0, width - 1, 2021)
    dx, dy = np.array([fit(points, c) for c in grid]).T
    dy = cv2.GaussianBlur(dy.reshape(-1, 1), (1, 25), 4).ravel()
    x = np.arange(width)
    mapped = x + np.interp(x, grid, dx)
    if np.min(np.diff(mapped)) <= 0:
        raise ValueError("Non-monotonic registration, review correspondences")
    mx = np.tile(mapped.astype(np.float32), (a.shape[0], 1))
    my = np.arange(a.shape[0], dtype=np.float32)[:, None] + np.interp(x, grid, dy).astype(
        np.float32
    )
    registered = cv2.remap(b, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
    for frame in (40, 110):
        section = np.s_[:660, (frame - 32) * STEP : (frame - 32 + 15) * STEP]
        corr = np.corrcoef(a[section].ravel(), registered[section].ravel())[0, 1]
        print(f"OUT {frame}-{frame + 14}, gray correlation {corr:.4f}")
    ids = 152 - (mapped + 0.5) / STEP
    return registered, np.round(np.r_[ids[::19], ids[-1]], 5).tolist()


def sample_points(r, x, first_line):
    # Take one real X/R pair near the middle of each block. The stride is continuous
    # across frame boundaries, including the partial frames at both ends.
    start = (SAMPLE // 2 - first_line) % SAMPLE
    lines = np.arange(start, LINES, SAMPLE)
    pos = first_line + lines
    lines = lines[(pos >= 0) & (pos < 101 * LINES)]
    r, x = r[lines], x[lines]
    valid = (r >= 950) & (r < 1650) & (x > 100) & (x < 1350)
    blocks = valid.reshape(len(lines), WIDTH // SAMPLE, SAMPLE)
    weights = SAMPLE - abs(np.arange(SAMPLE) - SAMPLE // 2)
    cols = (blocks * weights).argmax(axis=2) + np.arange(WIDTH // SAMPLE) * SAMPLE
    rr = np.arange(len(lines))[:, None]
    pairs = np.stack((x[rr, cols], r[rr, cols]), axis=-1)
    pairs[~blocks.any(axis=2)] = 0
    return np.rint(pairs * 10).astype("<u2")


def geometry(index):
    ranges, counts, points = [], [], []
    for n in range(32, 134):
        r = read(index, "out", n, "R")[:, :WIDTH]
        x = read(index, "out", n, "X")[:, :WIDTH]
        mask = (r > 0) & (r < 2400) & np.isfinite(x) & (x != -1) & (x != -1e6)
        density = downscale(mask.astype(np.float32))
        counts.append(np.rint(density * SHRINK**2).astype(np.uint8))
        ranges.append(downscale(np.where(mask, r, 0)) / np.maximum(0.01, density))
        points.append(sample_points(r, x, (n - 32) * LINES - OUT_LAG))
    start = OUT_LAG // SHRINK
    strip = slice(start, start + 101 * STEP)
    cloud = np.vstack(points)
    print(f"Sampled {np.count_nonzero(cloud[:, :, 1]):,} paired points")
    return np.vstack(ranges)[strip].T.copy(), np.vstack(counts)[strip].T.copy(), cloud


def heatmap(r, counts):
    """Color measured blocks only. Local relief shading is a display aid."""
    valid = (r >= 950) & (r < 1650) & (counts >= 2)
    valid &= cv2.boxFilter(valid.astype("uint8"), -1, (3, 3), normalize=False) >= 4
    raw = np.where(valid, r, 0)
    median = cv2.medianBlur(raw, 3)
    surface = np.where((median > 0) & (abs(median - raw) > 2.8), median, raw)
    shade = np.zeros_like(surface)
    for axis, weight in [(1, -0.42), (0, -0.72)]:
        a, b = np.roll(surface, 1, axis), np.roll(surface, -1, axis)
        grad = (b - a) * 0.5
        grad[(a == 0) | (b == 0)] = 0
        grad[[0, -1], :] = 0
        grad[:, [0, -1]] = 0
        shade += weight * grad / np.sqrt(2 + grad**2)
    coverage = cv2.GaussianBlur(valid.astype(np.float32), (13, 13), 2.8)
    shade = (0.95 + shade * 0.39) * (0.64 + coverage * 0.36)
    keys = [950, 1020, 1090, 1170, 1260, 1350, 1440, 1540, 1650]
    rgb = np.array(
        [
            [242, 122, 55],
            [247, 154, 71],
            [251, 198, 100],
            [199, 228, 139],
            [74, 215, 188],
            [37, 174, 195],
            [50, 122, 188],
            [65, 80, 154],
            [53, 40, 102],
        ]
    )
    colors = np.array([np.interp(np.arange(1651), keys, ch) for ch in rgb.T], dtype=np.float32).T
    out = colors[surface.astype(np.int32), ::-1] * shade[:, :, None]
    out[~valid] = [28, 20, 12]
    return np.clip(out, 0, 255).astype(np.uint8)


def webp(img, quality=87):
    ok, data = cv2.imencode(".webp", img, [cv2.IMWRITE_WEBP_QUALITY, quality])
    if not ok:
        raise ValueError("WebP encoding failed")
    return base64.b64encode(data).decode("ascii")


def build(base, output):
    cv2.setNumThreads(5)
    index = load_index(base)
    gray = gray_scan(index, "out")
    registered, mapping = align(gray, gray_scan(index, "in"))
    r, count, cloud = geometry(index)
    view = ROOT / "viewer"
    doc = (view / "template.html").read_text(encoding="utf-8")
    notices = "\n".join((ROOT / name).read_text(encoding="utf-8") for name in ("NOTICE.md", "LICENSE"))
    doc += "\n<!--\n" + notices.replace("--", "- -") + "\n-->\n"
    for ext in ("css", "js"):
        doc = doc.replace(f"@@{ext}@@", (view / f"viewer.{ext}").read_text(encoding="utf-8"))
    for code, img in [("A", gray), ("B", registered), ("H", heatmap(r, count))]:
        for tile, data in enumerate((img[:, :9500], img[:, 9500:])):
            doc = doc.replace(f"@@{code}{tile}@@", webp(data, 91 if code == "H" else 87))
    overview = cv2.resize(gray, (2656, 100), interpolation=cv2.INTER_AREA)
    doc = doc.replace("@@track@@", webp(overview))
    doc = doc.replace("@@pos@@", json.dumps(mapping, separators=(",", ":")))
    doc = doc.replace("@@cloud@@", base64.b64encode(cloud.tobytes()).decode("ascii"))
    if "@@" in doc:
        raise ValueError("Unfilled template field")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(doc, encoding="utf-8", newline="\n")
    print(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=ROOT / "data")
    parser.add_argument("--output", type=Path, default=ROOT / "outputs/linescan-20240301.html")
    args = parser.parse_args()
    build(args.data, args.output)
