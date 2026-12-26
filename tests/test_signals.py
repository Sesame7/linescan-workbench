"""Small synthetic cases for the two sample importers and the grille rule."""

import io
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))

import analyze
import billet
import preview


class SignalTest(unittest.TestCase):
    def test_csv_zero_and_negative_heights(self):
        csv = b"Profile\ncount,width\n2,3\nAxis,-1,0,1\nZ,-3,,0\nZ,1,2,3\n"
        x, z = billet.profile(io.BytesIO(csv))
        np.testing.assert_equal(x, [-1, 0, 1])
        np.testing.assert_equal(z, [[-3, np.nan, 0], [1, 2, 3]])

    def test_reject_constant_signal(self):
        with self.assertRaisesRegex(ValueError, "contrast"):
            analyze.detect(np.ones(400))

    def test_peak_count_follows_signal(self):
        # Different pitch and count from the real train grille.
        signal = 50 - 40 * np.cos(2 * np.pi * np.arange(1200) / 80)
        peaks, weak, pitch = analyze.detect(signal)
        self.assertEqual(pitch, 80)
        self.assertEqual(len(peaks), 15)
        self.assertFalse(weak.any())

    def test_point_pairs_share_the_same_pixel(self):
        shape = (preview.LINES, preview.WIDTH)
        r = np.full(shape, np.nan, dtype=np.float32)
        x = np.zeros(shape, dtype=np.float32)
        r[7, 7], x[7, 7] = 1111, -1
        r[7, 8], x[7, 8] = 1260, 301
        cloud = preview.sample_points(r, x, first_line=0)
        self.assertEqual(np.count_nonzero(cloud[:, :, 1]), 1)
        np.testing.assert_equal(cloud[0, 0], [3010, 12600])

    def test_stride_across_tail(self):
        shape = (preview.LINES, preview.WIDTH)
        r = np.full(shape, 1000, dtype=np.float32)
        x = np.full(shape, 200, dtype=np.float32)
        tail = preview.sample_points(r, x, first_line=101 * preview.LINES - preview.OUT_LAG)
        self.assertEqual(tail.shape, (53, 240, 2))


if __name__ == "__main__":
    unittest.main()
