"""Reduce sampled FDIR grids to monthly statistics for a WMO comparison."""

import calendar
import hashlib
import json
import math
import sys
import time
from pathlib import Path

import numcodecs
import numpy as np
import requests
from sample import ROOT, schedule

PROJECT = Path(__file__).resolve().parents[2]
WMO = json.loads((PROJECT / "api/src/climate/sunshine.json").read_text())["stations"]
LAT = 90 - np.arange(721) / 4
LON = np.arange(1440) / 4


# Each UTC hour is represented once per year-month. Split the 24 hours
# into two balanced sets to estimate sensitivity to sampling.
def batch(date):
    return (date.hour * 5 + date.year) % 24


def read(path, digest):
    raw = path.read_bytes()
    digest.update(hashlib.sha256(raw).digest())
    array = np.frombuffer(numcodecs.blosc.decompress(raw), "<f4").reshape(721, 1440)
    if not np.isfinite(array).all():
        raise ValueError(f"Missing data in {path}")
    return array


def static_grid(folder, name, digest):
    path = folder / name
    if not path.exists():
        response = requests.get(f"{ROOT}{name}/797712.0.0", timeout=30)
        response.raise_for_status()
        path.write_bytes(response.content)
    return read(path, digest)


def station_coordinates():
    return np.array([(s["latitude"], s["longitude"]) for s in WMO]).T


def corners(latitude, longitude):
    y = (90 - latitude) * 4
    x = (longitude % 360) * 4
    j, i = np.floor(y).astype(int), np.floor(x).astype(int)
    for dy in [0, 1]:
        for dx in [0, 1]:
            yield j + dy, (i + dx) % 1440, (1 - abs(y - j - dy)) * (1 - abs(x - i - dx))


def sample_mask(land):
    # Coastal collar includes sea-facing corners used by bilinear interpolation.
    eligible = land >= 0.01
    collar = np.logical_or.reduce(
        [np.roll(eligible, (y, x), (0, 1)) for y in [-1, 0, 1] for x in [-1, 0, 1]]
    )
    export = collar & (np.abs(LAT[:, None]) <= 70)
    compute = export.copy()
    # Also measure performance on small island stations beyond the mask.
    for j, i, _ in corners(*station_coordinates()):
        compute[j, i] = True
    return compute, export


def geometry(date):
    # NOAA fractional-year approximation. Evaluate solar elevation at
    # six ten-minute midpoints, counting only the sunlit part of each hour.
    f = (
        math.tau
        * (date.timetuple().tm_yday - 1 + (date.hour - 11.5) / 24)
        / (365 + calendar.isleap(date.year))
    )
    c, s = math.cos, math.sin
    eq = 229.18 * (
        0.000075
        + 0.001868 * c(f)
        - 0.032077 * s(f)
        - 0.014615 * c(2 * f)
        - 0.040849 * s(2 * f)
    )
    decl = (
        0.006918
        - 0.399912 * c(f)
        + 0.070257 * s(f)
        - 0.006758 * c(2 * f)
        + 0.000907 * s(2 * f)
        - 0.002697 * c(3 * f)
        + 0.00148 * s(3 * f)
    )
    angles = LON + (date.hour - 12) * 15 + eq / 4
    return decl, np.cos(np.radians(angles + np.arange(1.25, 15, 2.5)[:, None]))


def accumulate(totals, date, energy, y, x, sin_lat, cos_lat):
    decl, cos_hour = geometry(date)
    a = sin_lat * math.sin(decl)
    b = cos_lat * math.cos(decl)
    integral = np.zeros(len(y), dtype=np.float32)
    lit = np.zeros(len(y), dtype=np.float32)
    for angle in cos_hour.astype(np.float32):
        elevation = a + b * angle[x]
        integral += np.maximum(elevation, 0)
        lit += elevation > 0
    # FDIR is accumulated horizontal beam energy in J/m². Estimate
    # constant DNI during the illuminated part, ignoring dark substeps.
    dni = np.maximum(energy[y, x], 0) / (600 * np.maximum(integral, 1e-6))
    dni[integral == 0] = 0
    # The representative hour stands for this hour on every day of
    # the month. Store mean monthly totals across all 30 years.
    scale = calendar.monthrange(date.year, date.month)[1] / (6 * 30)
    weight = lit * scale
    totals[0] += weight * (dni >= 120)
    totals[1] += weight * (dni >= 300)
    totals[2] += weight * (dni >= 500)
    totals[3] += weight * np.minimum(dni, 1300) / 1000
    totals[4] += integral * scale
    totals[5] += weight


def main():
    folder = Path(sys.argv[1])
    digest = hashlib.sha256()
    land = static_grid(folder, "land_sea_mask", digest)
    height = static_grid(folder, "geopotential_at_surface", digest) / 9.80665
    mask, export = sample_mask(land)
    y, x = np.nonzero(mask)
    lat = np.radians(LAT[y]).astype(np.float32)
    sin_lat, cos_lat = np.sin(lat), np.cos(lat)
    normal = np.zeros((2, 12, 6, len(y)), dtype=np.float64)
    jobs = sorted(schedule(), key=lambda pair: (batch(pair[0]), pair[0]))
    start = time.monotonic()
    for n, (date, index) in enumerate(jobs, 1):
        path = folder / "raw" / str(index)
        if "--follow" in sys.argv:
            until = time.monotonic() + 240
            while not path.exists() and time.monotonic() < until:
                time.sleep(0.5)
        raw = read(path, digest)
        accumulate(
            normal[int(batch(date) >= 12), date.month - 1],
            date,
            raw,
            y,
            x,
            sin_lat,
            cos_lat,
        )
        if n % 360 == 0:
            print(n, round(time.monotonic() - start, 1), digest.hexdigest(), flush=True)
        if n in (2160, 4320, 8640):
            np.savez(
                folder / f"summary-{n}.npz",
                normal=normal.astype(np.float32),
                mask=mask,
                export=export,
                land=land,
                height=height,
                digest=digest.hexdigest(),
            )


if __name__ == "__main__":
    main()
