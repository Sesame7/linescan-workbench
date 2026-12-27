"""Restore the LR body sample or both full passes without replacing other files."""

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
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INDEX = ROOT / "datasets" / "20240301"
RELEASES = "https://github.com/Sesame7/linescan-workbench/releases/download/"
BASE = RELEASES + "data-20240301-v1/"
SUPPLEMENT = RELEASES + "data-20240301-supplement-v1/"
FOLDERS = {"in": "10_53_46_222-in", "out": "10_50_24_238-out"}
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


def dest(base, name, complete=False):
    parts = name.split("/")
    if (
        len(parts) < 3
        or parts[0] != "20240301"
        or parts[1] not in FOLDERS
        or any(not p or p in (".", "..") or "\\" in p or ":" in p for p in parts)
    ):
        raise ValueError(f"Unsafe path: {name}")
    if complete:
        parts[1] = FOLDERS[parts[1]]
    path = base.joinpath(*parts).resolve()
    if not path.is_relative_to((base / "20240301").absolute()):
        raise ValueError(f"Unsafe path: {name}")
    return path


def install(stream, target, row):
    """Never leave a half-written file at its final path."""
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        dir=target.parent, delete=False, suffix=".part"
    ) as tmp:
        part = Path(tmp.name)
    try:
        with part.open("wb") as f:
            shutil.copyfileobj(stream, f, 1024 * 1024)
        require_digest(part, row)
        if "mtime_ns" in row:
            os.utime(part, ns=(part.stat().st_atime_ns, row["mtime_ns"]))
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
                if "mtime_ns" in row:
                    os.utime(target, ns=(target.stat().st_atime_ns, row["mtime_ns"]))
                require_digest(target, row)
    finally:
        part.unlink(missing_ok=True)


def fetch(cache, row, url=BASE):
    name = row["name"]
    target = cache / name
    if target.exists():
        require_digest(target, row)
        return target
    req = urllib.request.Request(
        url + name, headers={"User-Agent": "linescan-workbench-restore"}
    )
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=100) as stream:
                install(stream, target, row)
            return target
        except (ValueError, OSError):
            if attempt == 3:
                raise
            time.sleep(2**attempt)


def unpack(archive, files, base, *, complete=False, direction=None):
    expected = {r["path"]: r for r in files}
    with zipfile.ZipFile(archive) as zf:
        members = zf.infolist()
        if len(members) != len(expected) or set(zf.namelist()) != set(expected):
            raise ValueError(f"Unexpected file list: {archive}")
        for obj in members:
            row = expected[obj.filename]
            if obj.file_size != int(row["bytes"]):
                raise ValueError(obj.filename)
            if direction and row["direction"] != direction:
                continue
            path = dest(base, obj.filename, complete)
            if path.exists():
                require_digest(path, row)
                continue
            with zf.open(obj) as src:
                install(src, path, row)


def packages(complete):
    """Resolve each ZIP against its own release. OUT 133 spans both manifests."""
    sets = [("", BASE)]
    if complete:
        sets.append(("supplement/", SUPPLEMENT))
    result = []
    covered, names = set(), set()
    for prefix, url in sets:
        files = rows(prefix + "files.csv")
        count = 0
        for bundle in rows(prefix + "archives.csv"):
            name = bundle["name"]
            match = ARCHIVE.fullmatch(name)
            if match:
                direction, first, last = match.groups()
                part = [
                    r
                    for r in files
                    if r["direction"] == direction
                    and r["frame"]
                    and int(first) <= int(r["frame"]) <= int(last)
                ]
            elif name == "lr-radar.zip" and url == SUPPLEMENT:
                part = [r for r in files if r["role"] == "radar"]
            else:
                raise ValueError(f"Unexpected archive: {name}")
            paths = {r["path"] for r in part}
            if (
                not paths
                or name in names
                or covered.intersection(paths)
                or len(part) != len(paths)
                or len(part) != int(bundle["files"])
                or any(
                    not r["path"].startswith(f"20240301/{r['direction']}/")
                    for r in part
                )
            ):
                raise ValueError(f"Inconsistent index: {name}")
            names.add(name)
            covered.update(paths)
            count += len(part)
            result.append((url, bundle, part))
        if count != len(files):
            raise ValueError(f"Uncovered files in {prefix}files.csv")
    if len(covered) != (1484 if complete else 608):
        raise ValueError("Incomplete file index")
    return result


def attach_times(plan):
    """Use original file times for both releases, independent of ZIP headers."""
    files = {r["path"]: r for _, _, part in plan for r in part}
    for record in rows("supplement/timestamps.csv"):
        path = record["path"]
        row = files.pop(path, None)
        if not row:
            raise ValueError(f"Unexpected or duplicate timestamp: {path}")
        folder = FOLDERS[row["direction"]]
        if record["source_path"] != folder + "/" + path.split("/", 2)[2]:
            raise ValueError(f"Wrong source path: {path}")
        stamp = datetime.strptime(record["modified_utc"], "%Y-%m-%dT%H:%M:%SZ")
        stamp = stamp.replace(tzinfo=UTC)
        row["mtime_ns"] = int(stamp.timestamp()) * 1_000_000_000
    if files:
        raise ValueError("Incomplete timestamp index")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    options = parser.add_mutually_exclusive_group()
    options.add_argument(
        "--verify", action="store_true", help="Check local files only, no downloads"
    )
    options.add_argument(
        "--archives",
        type=Path,
        action="append",
        help="Local ZIP directory (repeatable, no network)",
    )
    parser.add_argument(
        "--complete",
        action="store_true",
        help="Restore both releases and radar logs under data/complete/20240301/",
    )
    parser.add_argument("--dest", type=Path, help="Override the parent of 20240301/")
    parser.add_argument("--direction", choices=("in", "out"))
    args = parser.parse_args()
    default = ROOT / "data" / "complete" if args.complete else ROOT / "data"
    base = (args.dest or default).resolve()
    verified = []
    plan = packages(args.complete)
    if args.complete:
        attach_times(plan)
    changed_times = []
    for url, bundle, part in plan:
        wanted = [
            r for r in part if not args.direction or r["direction"] == args.direction
        ]
        if not wanted:
            continue
        name = bundle["name"]
        print(name, flush=True)
        paths = [(dest(base, r["path"], args.complete), r) for r in wanted]
        if not args.verify and any(not path.exists() for path, _ in paths):
            if args.archives:
                candidates = [folder / name for folder in args.archives]
                local = next((p for p in candidates if p.is_file()), candidates[0])
                require_digest(local, bundle)
            else:
                cache = ROOT / "work" / "downloads"
                local = fetch(
                    cache if url == BASE else cache / "supplement", bundle, url
                )
            unpack(local, part, base, complete=args.complete, direction=args.direction)
        for path, row in paths:
            require_digest(path, row)
            if args.complete and path.stat().st_mtime_ns != row["mtime_ns"]:
                changed_times.append(path)
            verified.append(row)
    size = sum(int(r["bytes"]) for r in verified)
    if args.complete and not changed_times:
        print(f"Modification times OK: {len(verified)} files.")
    print(f"SHA-256 OK: {len(verified)} files, {size} bytes.")
    if changed_times:
        raise SystemExit(
            f"Modification times differ on {len(changed_times)} files, "
            f"including {changed_times[0]}. Existing files were left unchanged. "
            "Restore to a new folder with --dest to preserve the recorded times."
        )


if __name__ == "__main__":
    main()
