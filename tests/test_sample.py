"""Regression tests that need neither the real images nor network access."""

import hashlib
import io
import sys
import tempfile
import unittest
import zipfile
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))

import archive
import curate
import restore


class SampleTest(unittest.TestCase):
    def test_selection(self):
        rows = restore.rows("files.csv")
        keys = {(r["direction"], int(r["frame"]), r["channel"]) for r in rows}
        expected = {
            (d, i, ch)
            for d, start in (("out", 32), ("in", 52))
            for i in range(start, start + 101)
            for ch in ("gray", "R", "X")
        }
        expected.update({("out", 133, "R"), ("out", 133, "X")})
        self.assertEqual(keys, expected)
        self.assertEqual(len(rows), len(expected))
        self.assertEqual(len({r["path"] for r in rows}), len(expected))
        self.assertEqual(sum(int(r["bytes"]) for r in rows), 7_107_922_432)
        for row in rows:
            d, i, ch = row["direction"], int(row["frame"]), row["channel"]
            self.assertEqual(row["role"], curate.classify(d, i, ch))
            self.assertIn(row["role"], {"body", "depth_tail"})
            self.assertRegex(row["sha256"], r"^[0-9a-f]{64}$")
            date, name, folder, filename = row["path"].split("/")
            self.assertEqual((date, name), ("20240301", d))
            if ch == "gray":
                self.assertEqual(folder, "LR-2D")
                self.assertEqual(int(curate.BMP.fullmatch(filename)[1]), i)
            else:
                self.assertEqual((folder, filename), ("LR-3D", f"{i}_{ch}.tiff"))

    def test_tail_and_excluded_frames(self):
        self.assertEqual(curate.classify("out", 133, "gray"), "end_transition")
        self.assertEqual(curate.classify("out", 133, "X"), "depth_tail")
        self.assertEqual(curate.classify("in", 251, "gray"), "unpaired")
        self.assertEqual(curate.classify("out", 31, "R"), "auxiliary_or_connection")
        self.assertEqual(curate.classify("in", 153, "X"), "auxiliary_or_connection")

    def test_packaging_blocks_unlisted_material(self):
        row = restore.rows("files.csv")[0]
        for change in [
            {"path": "20240301/in/LR-3D/settings.cfg"},
            {"path": "20240301/in/LR-3D/52_X.tiff"},
            {"path": "../private/20240301/in/LR-3D/52_R.tiff"},
            {"frame": "153", "path": "20240301/in/LR-3D/153_R.tiff"},
            {"role": "unpaired"},
        ]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                archive.validate({**row, **change})

    def test_packages_cover_all_images_once(self):
        rows = restore.rows("files.csv")
        bundles = restore.rows("archives.csv")
        self.assertEqual(len(bundles), 26)
        self.assertEqual(sum(int(r["bytes"]) for r in bundles), 2_127_176_253)
        assigned = Counter()
        for bundle in bundles:
            d, start, end = restore.ARCHIVE.fullmatch(bundle["name"]).groups()
            files = [
                row["path"]
                for row in rows
                if row["direction"] == d and int(start) <= int(row["frame"]) <= int(end)
            ]
            self.assertLessEqual(int(end) - int(start) + 1, archive.BATCH)
            self.assertEqual(len(files), int(bundle["files"]))
            self.assertRegex(bundle["sha256"], r"^[0-9a-f]{64}$")
            assigned.update(files)
        self.assertEqual(assigned, Counter(row["path"] for row in rows))


class RecoveryTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.name = "20240301/out/LR-3D/32_R.tiff"
        self.row = {"path": self.name, "bytes": 3, "sha256": hashlib.sha256(b"abc").hexdigest()}
        self.target = self.root / self.name

    def zipped(self, contents):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w") as bundle:
            for filename, data in contents.items():
                bundle.writestr(filename, data)
        stream.seek(0)
        return stream

    def test_repeated_restore_and_conflict(self):
        for _ in range(2):
            restore.unpack(self.zipped({self.name: b"abc"}), [self.row], self.root)
            self.assertEqual(self.target.read_bytes(), b"abc")
        self.target.write_bytes(b"xyz")
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            restore.unpack(self.zipped({self.name: b"abc"}), [self.row], self.root)
        self.assertEqual(self.target.read_bytes(), b"xyz")

    def test_corrupt_member(self):
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            restore.unpack(self.zipped({self.name: b"bad"}), [self.row], self.root)
        self.assertFalse(self.target.exists())
        self.assertFalse(list(self.root.rglob("*.part")))

    def test_traversal_and_extra_entries(self):
        with self.assertRaises(ValueError):
            restore.dest(self.root, "20240301/../outside")
        source = self.zipped({self.name: b"abc", "extra": b"other"})
        with self.assertRaisesRegex(ValueError, "Unexpected file list"):
            restore.unpack(source, [self.row], self.root)
        self.assertFalse(self.target.exists())


if __name__ == "__main__":
    unittest.main()
