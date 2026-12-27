"""Create portable ZIPs from the allow-listed frame manifest, then read them back."""

import argparse
import csv
import hashlib
import zipfile
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

from curate import BMP, MANIFEST, PUBLIC, ROOT, TIFF, classify, sha256, write_csv

STAGE = ROOT / "work/release"
BATCH = 8


def validate(row):
    """The original body release must never silently pick up supplementary frames."""
    d, n, ch = row["direction"], int(row["frame"]), row["channel"]
    parts = row["path"].split("/")
    if d not in ("out", "in") or ch not in ("gray", "R", "X"):
        raise ValueError(row)
    role = classify(d, n, ch)
    if row["role"] != role or role not in {"body", "depth_tail"}:
        raise ValueError(row)
    gray = ch == "gray"
    m = (BMP if gray else TIFF).fullmatch(parts[-1])
    if len(parts) != 4 or parts[:3] != ["20240301", d, "LR-2D" if gray else "LR-3D"]:
        raise ValueError(parts)
    if not m or int(m[1]) != n or (not gray and m[2] != ch):
        raise ValueError(row)
    src = (ROOT / "data" / row["path"]).resolve(strict=True)
    if not src.is_relative_to(PUBLIC.resolve()) or src.stat().st_size != int(row["bytes"]):
        raise ValueError(src)
    return src


def pack(job):
    name, rows = job
    path = STAGE / name
    if not path.exists():
        tmp = path.with_suffix(".part")
        with zipfile.ZipFile(
            tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6
        ) as archive:
            for row in rows:
                raw = validate(row).read_bytes()
                if hashlib.sha256(raw).hexdigest() != row["sha256"]:
                    raise ValueError(row["path"])
                info = zipfile.ZipInfo(row["path"], date_time=(2024, 3, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = 0o100644 << 16
                archive.writestr(info, raw, compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)
        tmp.rename(path)
    with zipfile.ZipFile(path) as archive:
        if archive.namelist() != [r["path"] for r in rows]:
            raise ValueError(name)
        for r in rows:
            with archive.open(r["path"]) as f:
                if hashlib.file_digest(f, "sha256").hexdigest() != r["sha256"]:
                    raise ValueError(r["path"])
    print(name, path.stat().st_size, flush=True)
    return [name, path.stat().st_size, sha256(path), len(rows)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers", type=int, default=5)
    args = parser.parse_args()
    groups = defaultdict(list)
    with (MANIFEST / "files.csv").open(encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    keys = set()
    for r in rows:
        validate(r)
        d, n = r["direction"], int(r["frame"])
        keys.add((d, n, r["channel"]))
        groups[(d, (n - (32 if d == "out" else 52)) // BATCH)].append(r)
    if len(keys) != 608 or len(rows) != 608:
        raise ValueError("Expected 606 primary files and two trailing depth files")
    jobs = []
    for (d, _), part in sorted(groups.items()):
        ns = [int(r["frame"]) for r in part]
        name = f"lr-{d}-{min(ns):03d}-{max(ns):03d}.zip"
        jobs.append((name, part))
    STAGE.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(args.workers) as pool:
        result = list(pool.map(pack, jobs))
    write_csv(MANIFEST / "archives.csv", ["name", "bytes", "sha256", "files"], result)
    print(len(result), "archives,", sum(r[1] for r in result), "bytes")


if __name__ == "__main__":
    main()
