"""Repeat the channel-lag and grille tests using only the public LR subset."""

import argparse
import csv
from collections import Counter
from pathlib import Path

import cv2
import numpy as np
from preview import ROOT, SHRINK, STEP, WIDTH, downscale, load_index, read

# Manually selected bands in stitched native scan lines. IN displayed in reverse.
GRILLES = {
    "out": (94, 106, [(2150, 5805), (6230, 9860)]),
    "in": (76, 89, [(2075, 5775), (6190, 9815)]),
}
SAMPLES = (40, 70, 105, 135, 165, 195, 225, 255, 290, 330, 360, 380)


def peaks(a):
    return np.flatnonzero((a[1:-1] > a[:-2]) & (a[1:-1] >= a[2:])) + 1


def detect(signal):
    """Return peak offsets and weak edge flags; no expected peak count is used."""
    g = cv2.GaussianBlur(np.asarray(signal, dtype=float).reshape(1, -1), (31, 1), 5).ravel()
    n = len(g)
    if n < 32 or not np.isfinite(g).all() or np.ptp(g) < 1e-5:
        raise ValueError("No usable contrast")
    fft = np.fft.rfft(g - g.mean(), 2 * n)
    ac = np.fft.irfft(abs(fft) ** 2)[: n // 4]
    local = peaks(ac)
    if not len(local):
        raise ValueError("No measurable pitch")
    pitch = int(local[ac[local].argmax()])
    lo, hi = np.percentile(g, [10, 95])
    candidates = peaks(g)
    candidates = candidates[g[candidates] > lo + 0.53 * (hi - lo)]
    accepted = []
    for pos in candidates[np.argsort(-g[candidates])]:
        if all(abs(pos - old) > 0.68 * pitch for old in accepted):
            accepted.append(pos)
    if len(accepted) < 2:
        raise ValueError("Not enough peaks")
    indices = np.sort(accepted)
    edge = np.minimum(indices, n - 1 - indices) < 0.5 * pitch
    weak = edge & (g[indices] < 0.8 * np.median(g[indices]))
    return indices, weak, pitch


def grille_rows(index):
    for direction, (first, last, windows) in GRILLES.items():
        images = [
            read(index, direction, n, "gray")[:, 1000:2650:4].copy() for n in range(first, last + 1)
        ]
        strip = np.vstack(images).T
        if direction == "in":
            strip = strip[:, ::-1]
        for side, (left, right) in zip(("left", "right"), windows):
            for center in SAMPLES:
                signal = np.median(strip[center - 10 : center + 11, left:right], axis=0)
                ids, weak, pitch = detect(signal)
                loc = " ".join(str(int(i + left)) for i in ids[weak])
                yield [
                    direction,
                    side,
                    1000 + 4 * center,
                    len(ids),
                    int((~weak).sum()),
                    int(weak.sum()),
                    pitch,
                    loc,
                ]


def edges(a, max_gradient):
    z = cv2.GaussianBlur(a.astype(np.float32), (3, 3), 0.85)
    return np.minimum(np.abs(cv2.Sobel(z, cv2.CV_32F, 1, 0)), max_gradient)


def lag(index, direction, first, last):
    """Search R up to 248 downsampled lines either side of a gray segment."""
    signal, depth = [], []
    for n in range(first - 2, last + 3):
        if first <= n <= last:
            signal.append(downscale(read(index, direction, n, "gray")[:, :WIDTH]))
        r = read(index, direction, n, "R")[:, :WIDTH]
        valid = (r > 0) & (r < 2400)
        density = downscale(valid.astype(np.float32))
        means = downscale(np.where(valid, r, 0)) / np.maximum(0.01, density)
        depth.append(np.where(density >= 0.08, np.minimum(means, 1650), 1650))
    template = edges(np.vstack(signal).T, 100)
    margin = 248
    cut = 2 * STEP - margin
    search = edges(cv2.medianBlur(np.ascontiguousarray(np.vstack(depth).T), 3), 48)
    score = cv2.matchTemplate(search[:, cut:-cut], template, cv2.TM_CCOEFF_NORMED).ravel()
    return (int(score.argmax()) - margin) * SHRINK, float(score.max())


def fine_lag(index, direction, first, last, coarse):
    """Independently check all original row phases near a coarse peak.

    Keep the same 5x5 support and gradient operator. Shift the source before
    pooling instead of interpolating the already downsampled edge scores.
    """
    gray, count, total = [], [], []
    for n in range(first - 2, last + 3):
        if first <= n <= last:
            gray.append(downscale(read(index, direction, n, "gray")[:, :WIDTH]))
        r = read(index, direction, n, "R")[:, :WIDTH]
        valid = (r > 0) & (r < 2400)
        shape = WIDTH // SHRINK, r.shape[0]
        count.append(cv2.resize(valid.astype(np.float32), shape, interpolation=cv2.INTER_AREA))
        total.append(cv2.resize(np.where(valid, r, 0), shape, interpolation=cv2.INTER_AREA))
    template = edges(np.vstack(gray).T, 100)
    count, total = np.vstack(count), np.vstack(total)
    results = []
    for offset in range(coarse - SHRINK, coarse + SHRINK + 1):
        start = 2 * STEP * SHRINK + offset
        stop = start + len(gray) * STEP * SHRINK

        def pool(data):
            return data[start:stop].reshape(len(gray) * STEP, SHRINK, -1).mean(axis=1)

        density = pool(count)
        mean = pool(total) / np.maximum(0.01, density)
        depth = np.where(density >= 0.08, np.minimum(mean, 1650), 1650)
        search = edges(cv2.medianBlur(np.ascontiguousarray(depth.T), 3), 48)
        score = cv2.matchTemplate(search, template, cv2.TM_CCOEFF_NORMED)
        results.append((float(score[0, 0]), offset))
    score, offset = max(results)
    return offset, score


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--data", type=Path, default=ROOT / "data")
    cli.add_argument("--output", type=Path, default=ROOT / "outputs/grille.csv")
    cli.add_argument("--fine", action="store_true", help="Also test native row offsets near each coarse peak")
    args = cli.parse_args()
    index = load_index(args.data)
    args.output.parent.mkdir(exist_ok=True, parents=True)
    records = list(grille_rows(index))
    with args.output.open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(
            [
                "direction",
                "side",
                "column",
                "candidates",
                "main_peaks",
                "weak_edge_peaks",
                "pitch_lines",
                "edge_locations",
            ]
        )
        writer.writerows(records)
    print(
        "Grille profiles (initial, retained) -> count:",
        dict(Counter((r[3], r[4]) for r in records)),
    )
    for direction, windows in (("out", [(39, 54), (109, 124)]), ("in", [(59, 74), (129, 144)])):
        for first, last in windows:
            offset, score = lag(index, direction, first, last)
            print(f"{direction} {first}-{last}: {offset:+d} lines, edge score {score:.3f}")
            if args.fine:
                rows, score = fine_lag(index, direction, first, last, offset)
                print(f"  source resolution: {rows:+d} lines, edge score {score:.5f}")


if __name__ == "__main__":
    main()
