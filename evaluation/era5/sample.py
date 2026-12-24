"""Download a balanced sample of ARCO-ERA5 hourly direct solar energy.

One occurrence of each UTC hour per month per year, each on a separate
date. Stay one day inside the month so local solar dates never cross the
month boundary. Use a stable permutation independent of the weather.
"""

import calendar
import concurrent.futures
import datetime as dt
import hashlib
import pathlib
import sys
import threading
import time

import requests
from urllib3.util.retry import Retry

ROOT = "https://storage.googleapis.com/gcp-public-data-arco-era5/ar/full_37-1h-0p25deg-chunk-1.zarr-v3/"
FIELD = "total_sky_direct_solar_radiation_at_surface"
EPOCH = dt.datetime(1900, 1, 1)


def schedule():
    for year in range(1991, 2021):
        for month in range(1, 13):
            days = calendar.monthrange(year, month)[1]
            hours = sorted(
                range(24),
                key=lambda h: hashlib.sha256(
                    f"ride-on-v1/{year}/{month}/{h}".encode()
                ).digest(),
            )
            for i, hour in enumerate(hours):
                day = 2 + (2 * i + 1) * (days - 2) // 48
                start = dt.datetime(year, month, day, hour)
                # fdir is accumulated over the hour ending at the stored time.
                yield start, int((start - EPOCH).total_seconds() // 3600) + 1


local = threading.local()


def download(folder, index):
    dest = folder / str(index)
    if dest.exists():
        return dest.stat().st_size
    tmp = dest.with_suffix(".part")
    if not hasattr(local, "session"):
        local.session = requests.Session()
        retry = Retry(
            total=5, backoff_factor=1, status_forcelist=(429, 500, 502, 503, 504)
        )
        local.session.mount(
            "https://", requests.adapters.HTTPAdapter(max_retries=retry)
        )
    with local.session.get(f"{ROOT}{FIELD}/{index}.0.0", timeout=40) as response:
        response.raise_for_status()
        tmp.write_bytes(response.content)
    tmp.replace(dest)
    return dest.stat().st_size


def main():
    folder = pathlib.Path(sys.argv[1])
    folder.mkdir(exist_ok=True, parents=True)
    indices = list(schedule())
    # Spread even the first batch across months and years.
    indices.sort(key=lambda row: ((row[0].hour * 5 + row[0].year) % 24, row[0]))
    if len(sys.argv) > 2:
        indices = indices[: int(sys.argv[2])]
    start = time.monotonic()
    total = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        for i, size in enumerate(
            pool.map(lambda item: download(folder, item[1]), indices), 1
        ):
            total += size
            if i % 120 == 0 or i == len(indices):
                print(
                    f"{i}/{len(indices)} {total / 1e6:.0f} MB {time.monotonic() - start:.0f}s",
                    flush=True,
                )


if __name__ == "__main__":
    main()
