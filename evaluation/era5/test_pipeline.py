"""Small offline checks. No weather archive or credentials required."""

import calendar
import datetime as dt
import unittest

import numpy as np
from reduce import accumulate, corners, station_coordinates
from sample import EPOCH, schedule
from validate import score, split_groups


class Pipeline(unittest.TestCase):
    def test_balanced_and_local(self):
        jobs = list(schedule())
        self.assertEqual(len(jobs), 8640)
        self.assertEqual(len({index for _, index in jobs}), 8640)
        self.assertEqual(len({t.date() for t, _ in jobs}), 8640)
        self.assertEqual(len({(t.year, t.month, t.hour) for t, _ in jobs}), 8640)
        for start, index in jobs:
            self.assertEqual(
                start + dt.timedelta(hours=1), EPOCH + dt.timedelta(hours=index)
            )
            for offset in (-12, 14):
                self.assertEqual(
                    start.month, (start + dt.timedelta(hours=offset)).month
                )

    def test_accumulated_horizontal_energy(self):
        # At the equator near solar noon on the equinox, one sunlit hour of
        # 200 W/m² should pass the physical threshold, not the brighter bins.
        t = dt.datetime(2010, 3, 20, 12)
        y = np.array([0, 0])
        x = np.array([0, 720])
        energy = np.full((1, 721), 200 * 3600)
        result = np.zeros((6, 2))
        accumulate(result, t, energy, y, x, np.zeros(2), np.ones(2))
        self.assertAlmostEqual(result[0, 0], calendar.monthrange(2010, 3)[1] / 30)
        self.assertEqual(result[1, 0], 0)
        self.assertTrue(np.all(result[:, 1] == 0))

    def test_folds_separate_nearby_stations(self):
        lat, lon = station_coordinates()
        folds, exclude = split_groups()
        for i in range(4):
            self.assertTrue(exclude[i, folds == i].all())
            for y, x in zip(lat[folds == i], lon[folds == i]):
                near = np.hypot(lat - y, (lon - x) * np.cos(np.radians(y))) < 0.85
                self.assertTrue(exclude[i, near].all())

    def test_dateline(self):
        for x in [-0.125, 359.875]:
            self.assertEqual(
                [
                    (int(i), float(w))
                    for _, i, w in corners(np.array(0.0), np.array(x))
                    if w > 0
                ],
                [(1439, 0.5), (0, 0.5)],
            )

    def test_existing_score_rules(self):
        np.testing.assert_allclose(
            score(np.array([0, 0.25, 0.325, 0.4, 1.0])), [12.5, 12.5, 6.25, 0, 0]
        )


if __name__ == "__main__":
    unittest.main()
