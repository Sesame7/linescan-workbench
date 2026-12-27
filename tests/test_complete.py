"""Coverage and separation of the two public acquisition releases."""

import hashlib
import io
import os
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))

import curate
import restore


class CompleteAcquisition(unittest.TestCase):
    def test_primary_unchanged_and_complete_assignment(self):
        body = restore.packages(False)
        all_data = restore.packages(True)
        self.assertEqual(len(body), 26)
        self.assertEqual(all_data[:26], body)
        self.assertEqual(len(all_data), 42)
        self.assertEqual({url for url, _, _ in body}, {restore.BASE})
        self.assertEqual({url for url, _, _ in all_data[26:]}, {restore.SUPPLEMENT})
        self.assertEqual(sum(int(b["bytes"]) for _, b, _ in all_data), 3_105_549_157)
        expected = {
            (d, str(i), ch)
            for d, (_, end, *_) in curate.SPLITS.items()
            for i in range(1, end + 1)
            for ch in ("gray", "R", "X")
            if d != "in" or i != 251 or ch == "gray"
        }
        expected.update(
            (d, "", ch) for d in restore.FOLDERS for ch in ("radar-in", "radar-out")
        )
        paths = set()
        size = 0
        for url, bundle, rows in all_data:
            self.assertRegex(bundle["sha256"], r"^[0-9a-f]{64}$")
            self.assertEqual(len(rows), int(bundle["files"]))
            for r in rows:
                d, i, ch = r["direction"], r["frame"], r["channel"]
                expected.remove((d, i, ch))
                self.assertEqual(restore.FOLDERS[d], curate.SPLITS[d][0])
                self.assertRegex(r["sha256"], r"^[0-9a-f]{64}$")
                self.assertNotIn(r["path"].casefold(), paths)
                paths.add(r["path"].casefold())
                size += int(r["bytes"])
                leaf = r["path"].removeprefix(f"20240301/{d}/")
                if ch.startswith("radar-"):
                    self.assertEqual(bundle["name"], "lr-radar.zip")
                    self.assertEqual(leaf, ch + ".txt")
                    self.assertEqual(r["role"], "radar")
                else:
                    self.assertEqual(r["role"], curate.classify(d, int(i), ch))
                    self.assertEqual(
                        url == restore.BASE, r["role"] in {"body", "depth_tail"}
                    )
                    if ch == "gray":
                        self.assertTrue(leaf.startswith("LR-2D/"))
                        self.assertEqual(curate.BMP.fullmatch(leaf[6:])[1], i)
                    else:
                        self.assertEqual(leaf, f"LR-3D/{i}_{ch}.tiff")
        self.assertFalse(expected)
        self.assertEqual(len(paths), 1484)
        self.assertEqual(size, 17_275_512_053)

    def test_modification_times_cover_both_releases(self):
        plan = restore.packages(True)
        restore.attach_times(plan)
        times = [r["mtime_ns"] for _, _, part in plan for r in part]
        self.assertEqual(len(times), 1484)
        self.assertTrue(all(t % 2_000_000_000 == 0 for t in times))
        self.assertEqual(min(times), 1_709_261_430_000_000_000)
        self.assertEqual(max(times), 1_709_261_722_000_000_000)
        data = restore.rows("supplement/timestamps.csv")
        for bad in (
            data[:-1],
            data + data[:1],
            [dict(data[0], source_path="wrong")] + data[1:],
        ):
            with (
                patch.object(restore, "rows", return_value=bad),
                self.assertRaises(ValueError),
            ):
                restore.attach_times(plan)

    def test_install_preserves_time_only_on_new_files(self):
        blob = b"original"
        stamp = 1_709_261_430_000_000_000
        row = {
            "mtime_ns": stamp,
            "bytes": len(blob),
            "sha256": hashlib.sha256(blob).hexdigest(),
        }
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "capture"
            restore.install(io.BytesIO(blob), dest, row)
            self.assertEqual(dest.stat().st_mtime_ns, stamp)
            later = stamp + 4_000_000_000
            os.utime(dest, ns=(later, later))
            restore.install(io.BytesIO(blob), dest, row)
            self.assertEqual(dest.stat().st_mtime_ns, later)
            with patch.object(restore.os, "link", side_effect=OSError("no hard links")):
                copy = Path(tmp) / "copy"
                restore.install(io.BytesIO(blob), copy, row)
                self.assertEqual(copy.stat().st_mtime_ns, stamp)
                self.assertEqual(copy.read_bytes(), blob)

    def test_direction_filter_does_not_unpack_other_radar(self):
        stream = io.BytesIO()
        rows = []
        with zipfile.ZipFile(stream, "w") as archive:
            for d in ("in", "out"):
                blob = d.encode()
                name = f"20240301/{d}/radar-in.txt"
                rows.append(
                    {
                        "path": name,
                        "direction": d,
                        "bytes": len(blob),
                        "sha256": hashlib.sha256(blob).hexdigest(),
                    }
                )
                archive.writestr(name, blob)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            restore.unpack(stream, rows, root, complete=True, direction="in")
            paths = [
                root / "20240301" / restore.FOLDERS[d] / "radar-in.txt"
                for d in ("in", "out")
            ]
            self.assertEqual(paths[0].read_bytes(), b"in")
            self.assertFalse(paths[1].exists())
            self.assertFalse((root / rows[0]["path"]).exists())
            restore.unpack(stream, rows, root, complete=True)
            self.assertEqual(paths[1].read_bytes(), b"out")
            paths[1].write_bytes(b"bad")
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                restore.unpack(stream, rows, root, complete=True)
            self.assertEqual(paths[1].read_bytes(), b"bad")

    def test_complete_layout_only_accepts_acquisition_paths(self):
        for name in (
            "elsewhere/in/file",
            "20240301/else/file",
            "20240301/out/../in/1.bmp",
            "20240301/in//file",
            "20240301/out/D:/file",
            "20240301/in/a\\b",
        ):
            with self.subTest(path=name), self.assertRaises(ValueError):
                restore.dest(Path.cwd(), name, True)


if __name__ == "__main__":
    unittest.main()
