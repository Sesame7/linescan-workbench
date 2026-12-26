"""Read the optional Zenodo billet dataset without flattening valid negative heights."""

import argparse
import csv
import hashlib
import io
import urllib.request
import zipfile
from pathlib import Path

import numpy as np
from restore import ROOT

URL = "https://zenodo.org/api/records/8190119/files/billett%20dataset%20upload.zip/content"
LENGTH = 51_867_448
MD5 = "57b87def0545413d5eada28aad5394bc"  # Publisher's ZIP checksum
DEFAULT = ROOT / "data/external/profiles-csv.zip"
CAMERA = ROOT / "data/external/billet-v1.zip"


def download(path, full=False):
    if path.exists():
        raise FileExistsError(path)
    with urllib.request.urlopen(URL, timeout=90) as response:
        buf = response.read(LENGTH + 1)
    if len(buf) != LENGTH or hashlib.md5(buf, usedforsecurity=False).hexdigest() != MD5:
        raise ValueError("The Zenodo archive differs from the published v1 checksum")
    path.parent.mkdir(parents=True, exist_ok=True)
    if full:
        with path.open("xb") as dest:
            dest.write(buf)
        return
    with (
        zipfile.ZipFile(io.BytesIO(buf)) as original,
        zipfile.ZipFile(path, "x", compression=8) as out,
    ):
        for file in original.namelist():
            if file.lower().endswith(".csv") and not file.split("/")[-1].startswith("."):
                out.writestr(file, original.read(file))


def profile(stream):
    reader = csv.reader(io.TextIOWrapper(stream, encoding="utf-8-sig"))
    for line in reader:
        if line == ["Profile"]:
            break
    else:
        raise ValueError("Profile section missing")
    next(reader)
    count, width = map(int, next(reader)[:2])
    header = next(reader)
    start = header.index("Axis") + 1
    xs = np.array(header[start:], dtype=float)
    if xs.size != width:
        raise ValueError("X count differs from advertised width")
    values = np.empty((count, width), dtype=np.float64)
    for i in range(count):
        row = next(reader)
        if len(row) != width + start or row[start - 1] != "Z":
            raise ValueError(f"Malformed profile {i}")
        values[i] = [value or np.nan for value in row[start:]]
    return xs, values


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file", type=Path)
    parser.add_argument("--camera", action="store_true", help="Use the complete archive with camera images")
    parser.add_argument("--download", action="store_true", help="Fetch Zenodo 8190119 if absent")
    args = parser.parse_args()
    args.file = args.file or (CAMERA if args.camera else DEFAULT)
    if args.download and not args.file.exists():
        download(args.file, full=args.camera)
    sizes = []
    with zipfile.ZipFile(args.file) as archive:
        for name in sorted(archive.namelist()):
            if "/profiles/" not in name or "cleaned profiles/" in name or not name.endswith(".csv"):
                continue
            with archive.open(name) as stream:
                x, z = profile(stream)
            print(f"{name}: {len(z)} x {len(x)}, {np.isfinite(z).mean():.1%} populated")
            sizes.append(len(z))
    print(f"{len(sizes)} recordings, {sum(sizes)} profiles")


if __name__ == "__main__":
    main()
