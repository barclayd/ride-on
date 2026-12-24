# Global seasonal sunshine coverage

## Recommendation

Keep [Ride On's existing WMO station averages](api.md#seasonal-sunshine)
where they cover the route. Pilot a global fallback calculated offline from
[Copernicus ERA5](https://cds.climate.copernicus.eu/datasets/reanalysis-era5-single-levels?tab=overview).
Keep the same Seasonal scoring switch and forecast. This investigation has
made no change to live sunshine scoring.

The missing input is the fraction of available daylight typically spent in
bright sunshine for that place and time of year. An overcast December ride
in Richmond gets the full winter adjustment because that fraction is around
22%. A December ride in Sydney gets no such adjustment because the local
fraction is around 53%. Simply counting hours between sunrise and sunset
would miss this difference.

## Where the current data runs out

I ran the existing station lookup for the 15th of July and December using
`wmo-1991-2020-tsun-min24-6.6`. These examples are individual points, so
coverage can vary along a route. A gap means there is no qualifying station
within 100 km. A gap currently leaves the full sunshine penalty in place.

| Location | Latitude, longitude | July | December |
|---|---|---:|---:|
| Richmond, UK | 51.46, −0.30 | 43.7% | 22.4% |
| Girona | 41.98, 2.82 | 63.4% | 51.0% |
| Sydney | −33.87, 151.21 | 66.6% | 52.6% |
| Tokyo | 35.68, 139.65 | 34.2% | 57.5% |
| New York | 40.71, −74.01 | Gap | Gap |
| Seattle | 47.60, −122.33 | Gap | Gap |
| Taipei | 25.03, 121.56 | Gap | Gap |
| Melbourne | −37.81, 144.96 | Gap | Gap |

## Options

| Source | What Ride On can use | Trade-off |
|---|---|---|
| [ERA5 hourly single levels](https://cds.climate.copernicus.eu/datasets/reanalysis-era5-single-levels?tab=overview) | Global 0.25° atmospheric grid back to 1940, including the entire 1991–2020 WMO period. The catalogue lists a CC BY licence. | Requires processing hourly radiation to estimate duration. Roughly 28 km north to south, so coasts, valleys and islands need particular scrutiny. |
| [Open-Meteo Historical Weather](https://open-meteo.com/en/docs/historical-weather-api) | Select ERA5 explicitly for a consistent history. Daily `sunshine_duration` gives modelled seconds of bright sunshine using the 120 W/m² direct normal irradiance threshold. Useful for a small comparison. | Hosted historical data for commercial use requires the [Professional plan or higher](https://open-meteo.com/en/pricing). Confirm bulk access and redistribution terms before considering a global import. |
| [EUMETSAT CM SAF SARAH-3](https://essd.copernicus.org/articles/16/5243/2024/) | Satellite-derived sunshine duration from 1983 on a finer 0.05° grid. Useful for checking the calculation in Europe and Africa. | Its Meteosat footprint extends only from 65°W to 65°E and 65°S to 65°N. It misses New York, Taiwan and Australia. |

## Feasibility check

I read 24 consecutive hourly grids ending from 01:00 UTC on 15 December
2019 through 00:00 UTC the following day using the public
[Google Research ARCO-ERA5 archive](https://github.com/google-research/arco-era5).
The field was `total_sky_direct_solar_radiation_at_surface` in
`ar/full_37-1h-0p25deg-chunk-1.zarr-v3`. All 24 grids contained finite values
at all 721 × 1,440 positions, including the New York gap. The transfer was
39.2 MB compressed. One day demonstrates access and grid coverage only.

A full 1991–2020 pass needs 262,992 hourly grids. At the sample compression
ratio this is about 430 GB of input, with actual size varying by season. Stream
and reduce by month close to the archive. The final twelve monthly fractions
at one byte per value would take about 11.9 MiB worldwide before compression,
reserving 255 for unavailable. Version and serve small geographic tiles,
keeping raw data and processing out of the recommendation request.

## How to validate the fallback

1. Start with representative stations across seasons and both hemispheres.
   Include Richmond, coastal routes, uplands and winter cloud belts. Hold
   stations back from calibration and compare estimates with their observed
   1991–2020 sunshine fractions.
2. The [ERA5 field definition](https://developers.google.com/earth-engine/datasets/catalog/ECMWF_ERA5_HOURLY)
   gives direct energy on a horizontal plane in J/m². Account for solar
   elevation and the sunlit part of each hour to estimate direct normal
   irradiance. Estimate time above 120 W/m² before aggregation. Hourly
   energy cannot resolve short sunny spells exactly. Check the effect against
   station observations and SARAH-3, especially in low winter sun.
3. Sum estimated duration by local solar month and divide by the same
   astronomical daylight total as the WMO importer, including leap days.
   Preserve missing data and polar night as unavailable. Record attribution,
   calculation version, reference period and coverage.
4. Measure errors in the resulting penalty as well as in sunshine duration.
   Check both sides of the 25% and 40% cut-offs and route sections at the
   100 km station boundary. At a 25% sunshine weight, a three percentage
   point error in the transition band changes an overcast ride's sunshine
   loss by up to 2.5 points before other score effects.
5. Only fill uncovered sections after validation. If the grid is unavailable,
   retain existing scoring for those sections. Keep observed and modelled
   coverage identifiable in the assessment.
