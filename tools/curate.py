"""Read-only import of the 2024-03-01 acquisition. Only selected images are releasable."""

import argparse
import csv
import hashlib
import re
import shutil
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPLITS = {
    "out": ("10_50_24_238-out", 243, 32, 132, 133),
    "in": ("10_53_46_222-in", 251, 52, 152, 152),
}
BMP = re.compile(r"([1-9]\d*)~2024-3-1_10_\d{1,2}_\d{1,2}_\d{1,3}\.bmp")
TIFF = re.compile(r"([1-9]\d*)_([RX])\.tiff")
MANIFEST = ROOT / "datasets/20240301"
PRIVATE = ROOT / "data/private/20240301"
PUBLIC = ROOT / "data/20240301"


def classify(direction, index, channel):
    """The last OUT depth pair is needed for the 795-row offset."""
    _, _, start, last, depth_last = SPLITS[direction]
    if channel in {"R", "X"} and last < index <= depth_last:
        return "depth_tail"
    if start <= index <= last:
        return "body"
    if direction == "in" and index == 251:
        return "unpaired"
    if (direction == "out" and 9 <= index <= 31) or (direction == "in" and 153 <= index <= 176):
        return "auxiliary_or_connection"
    if (direction, index) in {("out", 133), ("out", 134), ("in", 51)}:
        return "end_transition"
    return "background_or_low_signal"


def sha256(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def inspect(source):
    records, exclusions = [], []
    for direction, (folder, count, *_) in SPLITS.items():
        src = source / folder
        if not src.is_dir():
            raise FileNotFoundError(src)
        seen = set()
        for p in sorted(src.rglob("*")):
            if p.is_symlink():
                raise ValueError(f"Unexpected link: {p}")
            if not p.is_file():
                continue
            rel = p.relative_to(src)
            if rel.as_posix() in {"radar-in.txt", "radar-out.txt"}:
                records.append((p, direction, 0, "log", "radar", rel))
                continue
            m = BMP.fullmatch(p.name) if rel.parent.as_posix() == "LR-2D" else None
            channel = "gray"
            if not m and rel.parent.as_posix() == "LR-3D":
                m = TIFF.fullmatch(p.name)
                if m:
                    channel = m[2]
            if not m:
                exclusions.append(
                    (p.relative_to(source).as_posix(), p.stat().st_size, "not_image_or_radar")
                )
                continue
            index = int(m[1])
            key = (index, channel)
            if key in seen:
                raise ValueError(f"Repeated frame: {p}")
            seen.add(key)
            expected = 3892278 if channel == "gray" else 15570646
            if p.stat().st_size != expected:
                raise ValueError(f"Wrong file length: {p}")
            records.append((p, direction, index, channel, classify(direction, index, channel), rel))
        required = {(i, ch) for i in range(1, count + 1) for ch in ("gray", "R", "X")}
        if direction == "in":
            required.remove((251, "R"))
            required.remove((251, "X"))
        if seen != required:
            raise ValueError(f"Unexpected or missing frames in {direction}: {seen ^ required}")
    return records, exclusions


def write_csv(path, names, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(names)
        writer.writerows(rows)


def copy_one(rec):
    p, direction, index, ch, reason, rel = rec
    share = reason in {"body", "depth_tail"}
    out = (PUBLIC if share else PRIVATE / reason) / direction / rel
    out.parent.mkdir(parents=True, exist_ok=True)
    before = p.stat()
    digest = sha256(p)
    if not out.exists():
        with p.open("rb") as src, out.open("xb") as dst:
            shutil.copyfileobj(src, dst, 1024 * 1024)
        shutil.copystat(p, out)
    if sha256(out) != digest or p.stat().st_mtime_ns != before.st_mtime_ns:
        raise ValueError(f"Source changed or copy differs, check {out}")
    return (
        share,
        direction,
        index,
        ch,
        reason,
        before.st_size,
        digest,
        out.relative_to(ROOT / "data").as_posix(),
        f"{p.parent.parent.name}/{p.parent.name}/{p.name}"
        if index
        else f"{p.parent.name}/{p.name}",
    )


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("source", type=Path, help="Original 20240301 directory")
    args = cli.parse_args()
    records, exclusions = inspect(args.source.resolve())
    start = time.monotonic()
    done = []
    # Serialise the selected set first so packaging can start while local-only files copy.
    for public in (True, False):
        part = sorted(
            (r for r in records if (r[4] in {"body", "depth_tail"}) == public),
            key=lambda r: (r[1], r[2], r[3]),
        )
        with ThreadPoolExecutor(3) as pool:
            for row in pool.map(copy_one, part):
                done.append(row)
                if len(done) % 100 == 0:
                    print(
                        f"{len(done)} / {len(records)} verified, {time.monotonic() - start:.1f}s",
                        flush=True,
                    )
        if public:
            write_csv(
                MANIFEST / "files.csv",
                ["direction", "frame", "channel", "role", "bytes", "sha256", "path"],
                [r[1:-1] for r in done],
            )
            print("Ready for packaging", flush=True)
    write_csv(
        PRIVATE / "inventory.csv",
        ["public", "direction", "frame", "channel", "role", "bytes", "sha256", "local", "source"],
        done,
    )
    write_csv(PRIVATE / "skipped.csv", ["source", "bytes", "reason"], exclusions)
    print(Counter(r[4] for r in done), "Skipped:", len(exclusions))
    for share in (True, False):
        print("Public" if share else "Private", sum(r[5] for r in done if r[0] == share), "bytes")


if __name__ == "__main__":
    main()
