"""Reproduce the reviewed land grid after the geographic validation passes."""

import base64
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from reduce import PROJECT
from validate import Climate, design, fit, validation

VERSION = "era5-wmo-1991-2020-v1"
ERA5 = "775fdd6c217303a2214adcfee2578834f1b0b4eac4ffbdd41fac78110acbb8d2"
STATIONS = "cb0b057c724999e4ea7dc92f6769c43cf6cbc2a3dff8742d6a63976356449e72"
OUTPUT = PROJECT / "api/src/climate"


def pack(climate, beta):
    # Twelve bytes per cell form exactly sixteen base64 characters.
    # Omit open water, keeping consecutive longitude runs per latitude.
    cells = np.zeros((*climate.export.shape, 12), np.uint8)
    selected = np.flatnonzero(climate.export[climate.y, climate.x])
    for indices in np.array_split(selected, 128):
        x = design(climate.values(indices), climate.attributes(indices))
        estimate = x @ beta
        if not np.isfinite(estimate).all():
            raise ValueError("Non-finite estimate")
        cells[climate.y[indices], climate.x[indices]] = np.rint(
            250 * np.clip(estimate, 0, 1)
        ).astype(np.uint8)
    rows = []
    for y, row in enumerate(climate.export):
        edges = np.flatnonzero(np.diff(np.r_[False, row, False]))
        rows.append(
            [
                {
                    "x": int(start),
                    "data": base64.b64encode(cells[y, start:end].tobytes()).decode(),
                }
                for start, end in edges.reshape(-1, 2)
            ]
        )
    return {
        "version": VERSION,
        "source": "https://doi.org/10.24381/cds.adbb2d47",
        "attribution": "Contains modified Copernicus Climate Change Service information (2026). Ride On estimates derived from ERA5 (Hersbach et al., 2023) and calibrated with WMO 1991–2020 sunshine normals.",
        "licence": "https://creativecommons.org/licenses/by/4.0/",
        "rows": rows,
    }


def main():
    climate = Climate(Path(sys.argv[1]), 8640)
    station_hash = hashlib.sha256((OUTPUT / "sunshine.json").read_bytes()).hexdigest()
    if climate.digest != ERA5 or station_hash != STATIONS:
        raise SystemExit("Review and version changes to the source datasets first.")
    report, features = validation(climate, True)
    if not (report["calibrated"]["pass"] and report["outOfFold"]["pass"]):
        raise SystemExit(
            "Validation failed. Retain the previous scoring configuration."
        )
    # Refit the fixed model on all eligible stations only after validation.
    beta = fit(features, climate.eligible)
    grid = pack(climate, beta)
    encoded = (
        json.dumps(grid, separators=(",", ":"), ensure_ascii=False) + "\n"
    ).encode()
    report.update(
        version=VERSION,
        stationHash=station_hash,
        gridHash=hashlib.sha256(encoded).hexdigest(),
        gridPoints=int(climate.export.sum()),
    )
    (OUTPUT / "era5-sunshine.json").write_bytes(encoded)
    Path(__file__).with_name("validation.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )
    print(report["gridHash"], report["gridPoints"], "grid points")


if __name__ == "__main__":
    main()
