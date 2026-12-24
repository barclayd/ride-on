"""Validate the same quantised monthly fractions and bilinear lookup used by Ride On."""

import argparse
import hashlib
import json
import math
from pathlib import Path

import numpy as np
from reduce import LAT as ROW_LATITUDE
from reduce import WMO, corners, station_coordinates

OBSERVED = np.array([station["monthly"] for station in WMO])
LAT, LON = station_coordinates()


def split_groups():
    def group(y, x):
        key = f"ride-on-1/{math.floor(y / 10)}/{math.floor(x / 10)}"
        return hashlib.sha256(key.encode()).digest()[0] % 4

    folds = np.array([group(y, x) for y, x in zip(LAT, LON)])
    lat, lon = np.radians(LAT), np.radians(LON)
    xyz = np.stack(
        (np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)), axis=1
    )
    near = (xyz @ xyz.T) >= math.cos(100 / 6371)
    # A station can never be in both training and testing, including
    # when a block boundary runs through a cluster of stations.
    exclude = np.array([near[:, folds == i].any(axis=1) for i in range(4)])
    return folds, exclude


def score(fraction):
    return 12.5 * np.clip((0.4 - fraction) / 0.15, 0, 1)


def stats(ref, pred):
    err = pred - ref
    impact = score(pred) - score(ref)
    ae = np.abs(impact)
    baseline = score(ref).mean()
    return {
        "months": ref.size,
        "biasPP": round(100 * err.mean(), 3),
        "maePP": round(100 * np.abs(err).mean(), 3),
        "unadjustedMAE": round(baseline, 3),
        "scoreBias": round(impact.mean(), 3),
        "scoreMAE": round(ae.mean(), 3),
        "p90": round(np.percentile(ae, 90), 3),
        "p95": round(np.percentile(ae, 95), 3),
        "above8Pct": round(100 * (ae > 8).mean(), 3),
    }


def performance(ref, pred):
    overall = stats(ref, pred)
    cloudy = ref < 0.4
    relevant = stats(ref[cloudy], pred[cloudy])
    return {
        "all": overall,
        "below40": relevant,
        "pass": bool(
            overall["scoreMAE"] < 1.5
            and overall["scoreMAE"] <= 0.65 * overall["unadjustedMAE"]
            and overall["p90"] < 4.5
            and overall["above8Pct"] < 3
            and relevant["scoreMAE"] < 3
        ),
    }


def design(values, height):
    # Use only the radiation cycle, solar geometry and elevation. Annual
    # averages help distinguish persistently cloudy cells from a dark winter.
    raw, bright, strong, beam, elevation, lit = np.moveaxis(values, -1, 0)
    variables = [raw, bright, strong, beam, elevation / np.maximum(lit, 0.01)]
    annual = [
        np.broadcast_to(v.mean(axis=1, keepdims=True), v.shape) for v in variables
    ]
    # Share 1/8 with each adjacent month to damp sampling noise. Keep
    # the local solar geometry for the target month.
    monthly = [
        0.75 * v + 0.125 * (np.roll(v, 1, axis=1) + np.roll(v, -1, axis=1))
        for v in variables[:4]
    ] + [variables[4]]
    h = np.broadcast_to(np.clip(height, 0, 3000) / 1000, raw.shape)
    # Ridge-regularised quadratic regression. Elevation enters linearly.
    predictors = monthly + annual + [h]
    quadratic = [v * w for i, v in enumerate(predictors[:-1]) for w in predictors[i:]]
    return np.stack([np.ones_like(raw), *predictors, *quadratic], axis=-1)


def fit(features, train):
    x = features[train].reshape(-1, features.shape[-1])
    y = OBSERVED[train].ravel()
    return np.linalg.solve(x.T @ x + np.eye(x.shape[1]) * 0.1, x.T @ y)


def quantise(fraction):
    return np.rint(np.clip(fraction, 0, 1) * 250) / 250


class Climate:
    def __init__(self, folder, count):
        summary = np.load(folder / f"summary-{count}.npz")
        self.digest = str(summary["digest"])
        self.mask = summary["mask"]
        # Avoid extrapolating through polar night. The raw comparison still
        # covers all stations, including those beyond the fallback's mask.
        self.export = summary["export"] & (np.abs(ROW_LATITUDE[:, None]) <= 66)
        self.eligible = np.logical_and.reduce(
            [self.export[y, x] | (w == 0) for y, x, w in corners(LAT, LON)]
        )
        self.land = summary["land"]
        self.height = summary["height"]
        self.normal = summary["normal"]
        self.daylight = np.array(json.loads((folder / "daylight.json").read_text()))
        self.y, self.x = np.nonzero(self.mask)
        ids = np.full(self.mask.shape, -1, dtype=np.int32)
        ids[self.mask] = np.arange(len(self.y))
        self.corners = [(ids[y, x], w) for y, x, w in corners(LAT, LON)]
        assert all((i >= 0).all() for i, _ in self.corners)
        self.count = count

    def values(self, indices, half=None):
        y = self.y[indices]
        normal = self.normal[:, :, :, indices].astype(np.float64)
        averaged = (
            normal.sum(axis=0) * (8640 / self.count)
            if half is None
            else normal[half] * 2
        )
        return averaged.transpose(2, 0, 1) / np.maximum(1, self.daylight[y, :, None])

    def attributes(self, indices):
        return self.height[self.y[indices], self.x[indices], None]

    def at_stations(self, half=None):
        return [
            (self.values(i, half), self.attributes(i), w[:, None])
            for i, w in self.corners
        ]


def validation(climate, final=False):
    folds, exclude = split_groups()
    sample = climate.at_stations()
    features = [(design(values, height), w) for values, height, w in sample]
    averaged = sum(x * w[:, :, None] for x, w in features)
    raw = sum(quantise(values[:, :, 0]) * w for values, _, w in sample)
    out = np.full_like(raw, np.nan)
    sizes = []
    for fold in range(0 if final else 1, 4):
        train = ~exclude[fold] & climate.eligible
        if not final:
            train &= ~exclude[0]
        test = folds == fold
        beta = fit(averaged, train)
        sizes.append({"fold": fold, "train": int(train.sum()), "test": int(test.sum())})
        out[test] = sum(quantise(x[test] @ beta) * w[test] for x, w in features)
    keep = (folds == 0) if final else ~exclude[0]
    evaluation = keep & climate.eligible
    ref = OBSERVED[evaluation]
    estimate = out[evaluation]
    report = {
        "inputHash": climate.digest,
        "hours": climate.count,
        "folds": sizes,
        "physical": performance(ref, raw[evaluation]),
        "calibrated": performance(ref, estimate),
        "groups": groups(climate, evaluation, out),
        "eligibleStations": int(evaluation.sum()),
    }
    if final:
        # Hold the coefficients fixed and split the meteorological inputs.
        # Differences show sensitivity to the selection of hours, separate
        # from model error against stations.
        beta = fit(averaged, ~exclude[0] & climate.eligible)
        halves = [
            sum(
                quantise(design(v, h) @ beta) * w
                for v, h, w in climate.at_stations(half)
            )[evaluation]
            for half in (0, 1)
        ]
        report["splitSample"] = stats(*halves)
        ok = climate.eligible
        report["outOfFold"] = performance(OBSERVED[ok], out[ok])
        report["allGroups"] = groups(climate, ok, out)
        report["physicalAllStations"] = performance(OBSERVED, raw)
        report["allStationsCovered"] = int(ok.sum())
        # All 1,673 stations. Unsupported station-months retain zero relief.
        relief = np.where(ok[:, None], score(out), 0)
        report["scoreMAEIncludingGaps"] = round(
            float(abs(relief - score(OBSERVED)).mean()), 3
        )
    return report, averaged


def groups(climate, keep, estimate):
    lat = LAT[:, None]
    centre_height = sum(climate.attributes(i) * w[:, None] for i, w in climate.corners)
    coast = (
        sum(
            climate.land[climate.y[i], climate.x[i], None] * w[:, None]
            for i, w in climate.corners
        )
        < 0.95
    )
    months = np.arange(12)[None, :]
    subsets = {
        "north": lat >= 0,
        "south": lat < 0,
        "tropical": abs(lat) < 23.5,
        "mid": (abs(lat) >= 23.5) & (abs(lat) < 55),
        "high": abs(lat) >= 55,
        "upland": centre_height >= 800,
        "coast": coast,
        "winter": np.where(lat >= 0, (months + 1) % 12 < 3, (months - 5) % 12 < 3),
        "summer": np.where(lat < 0, (months + 1) % 12 < 3, (months - 5) % 12 < 3),
        "below25": OBSERVED <= 0.25,
        "transition": (OBSERVED > 0.25) & (OBSERVED < 0.4),
        "sunny": OBSERVED >= 0.4,
    }
    results = {}
    for key, mask in subsets.items():
        selected = np.broadcast_to(mask & keep[:, None], OBSERVED.shape)
        if selected.any():
            results[key] = stats(OBSERVED[selected], estimate[selected])
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    parser.add_argument("--count", type=int, default=8640, choices=(2160, 4320, 8640))
    parser.add_argument("--final", action="store_true")
    args = parser.parse_args()
    if args.final and args.count != 8640:
        raise SystemExit("The reserved test uses the complete sample.")
    climate = Climate(args.folder, args.count)
    report, _ = validation(climate, args.final)
    print(json.dumps(report, indent=2))
