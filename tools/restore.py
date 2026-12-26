"""Download or unpack the LR sample without overwriting different local files."""

import argparse
import csv
import hashlib
import os
import re
import shutil
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INDEX = ROOT / "datasets" / "20240301"
BASE = "https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-v1/"
ARCHIVE = re.compile(r"lr-(in|out)-(\d{3})-(\d{3})\.zip")


def rows(name):
    with (INDEX / name).open(encoding="utf-8", newline="") as stream:
        return list(csv.DictReader(stream))


def require_digest(path, row):
    if path.stat().st_size != int(row["bytes"]):
        raise ValueError(f"Size mismatch: {path}")
    with path.open("rb") as f:
        actual = hashlib.file_digest(f, "sha256").hexdigest()
    if actual != row["sha256"]:
        raise ValueError(f"SHA-256 mismatch: {path}")


def dest(base, name):
    path = (base / name).resolve()
    if not path.is_relative_to((base / "20240301").absolute()):
        raise ValueError(f"Unsafe path: {name}")
    return path


def install(stream, target, row):
    """Never leave a half-written file at its final path."""
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False, suffix=".part") as tmp:
        part = Path(tmp.name)
    try:
        with part.open("wb") as f:
            shutil.copyfileobj(stream, f, 1024 * 1024)
        require_digest(part, row)
        if target.exists():
            require_digest(target, row)
        else:
            # Link first, then drop the temporary name. An existing file wins a race.
            try:
                os.link(part, target)
            except FileExistsError:
                require_digest(target, row)
            except OSError:
                with target.open("xb") as dst, part.open("rb") as src:
                    shutil.copyfileobj(src, dst)
                require_digest(target, row)
    finally:
        part.unlink(missing_ok=True)


def fetch(cache, row):
    name = row["name"]
    target = cache / name
    if target.exists():
        require_digest(target, row)
        return target
    req = urllib.request.Request(BASE + name, headers={"User-Agent": "linescan-workbench-restore"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=100) as stream:
                install(stream, target, row)
            return target
        except (ValueError, OSError):
            if attempt == 3:
                raise
            time.sleep(2**attempt)


def unpack(archive, files, base):
    expected = {r["path"]: r for r in files}
    with zipfile.ZipFile(archive) as zf:
        members = zf.infolist()
        if len(members) != len(expected) or set(zf.namelist()) != set(expected):
            raise ValueError(f"Unexpected file list: {archive}")
        for obj in members:
            row = expected[obj.filename]
            path = dest(base, obj.filename)
            if obj.file_size != int(row["bytes"]):
                raise ValueError(obj.filename)
            if path.exists():
                require_digest(path, row)
                continue
            with zf.open(obj) as src:
                install(src, path, row)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    options = parser.add_mutually_exclusive_group()
    options.add_argument(
        "--verify", action="store_true", help="Check local images only, no downloads"
    )
    options.add_argument("--archives", type=Path, help="Use local ZIPs only")
    parser.add_argument("--dest", type=Path, default=ROOT / "data", help="Parent of 20240301/")
    parser.add_argument("--direction", choices=("in", "out"))
    args = parser.parse_args()
    base = args.dest.resolve()
    images = [
        r for r in rows("files.csv") if not args.direction or r["direction"] == args.direction
    ]
    needed = {r["path"] for r in images}
    if not needed or len(needed) != len(images):
        raise ValueError("Missing or duplicate files in manifest")
    for bundle in rows("archives.csv"):
        m = ARCHIVE.fullmatch(bundle["name"])
        if not m:
            raise ValueError(bundle["name"])
        if args.direction and args.direction != m[1]:
            continue
        part = [
            r
            for r in images
            if r["direction"] == m[1] and int(m[2]) <= int(r["frame"]) <= int(m[3])
        ]
        if len(part) != int(bundle["files"]) or any(r["path"] not in needed for r in part):
            raise ValueError(f"Inconsistent index: {bundle['name']}")
        print(bundle["name"], flush=True)
        if not args.verify and any(not dest(base, r["path"]).exists() for r in part):
            if args.archives:
                local = args.archives / bundle["name"]
                require_digest(local, bundle)
            else:
                local = fetch(ROOT / "work" / "downloads", bundle)
            unpack(local, part, base)
        for r in part:
            require_digest(dest(base, r["path"]), r)
            needed.remove(r["path"])
    if needed:
        raise ValueError(f"Uncovered files: {len(needed)}")
    print(f"SHA-256 OK: {len(images)} files, {sum(int(r['bytes']) for r in images)} bytes.")


if __name__ == "__main__":
    main()
