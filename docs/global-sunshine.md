# Filling gaps in seasonal sunshine scoring

Ride On keeps the existing [WMO station calculation](api.md#seasonal-sunshine)
wherever it works. From API v0.54.0 a route section without a qualifying
station can use a calibrated estimate from ERA5. The grid is bundled with the
API. A ride needs no additional requests, settings or permissions.

For a completely overcast ride with 25% sunshine importance and all other
conditions ideal, the range is 75 to 87.5. The seasonal reference decides
how much of the sunshine loss to forgive. It never changes the forecast.

| Location | Source used | Bright share of December daylight | July |
|---|---|---:|---:|
| Richmond, UK (51.44, −0.29) | WMO | 22.4% | 43.7% |
| Seattle (47.60, −122.33) | ERA5 estimate | 24.0% | 56.9% |
| New York (40.71, −74.01) | ERA5 estimate | 42.4% | 58.6% |
| Taipei (25.03, 121.56) | ERA5 estimate | 22.4% | 52.4% |
| Melbourne (−37.81, 144.96) | ERA5 estimate | 50.9% | 40.8% |

These are mid-month reference values at specific coordinates. In December,
Seattle gets the full adjustment and New York keeps the ordinary penalty.
Even on a short winter day, sunshine can be common during the available daylight.

## Decision and validation

The direct conversion from hourly solar energy to sunshine duration failed.
On the independent test it overstated the sunshine fraction by 24.5 percentage
points. An hour with intermittent bright spells can have enough accumulated
energy to look sunny for the whole hour. We calibrated the fraction against
WMO station observations before applying the existing scoring curve.

For each test station, we simulated a coverage gap and compared the resulting
sunshine adjustment with the one calculated from that station's own observations.
The test case is a uniformly overcast ride with 25% sunshine importance.
The figures below are absolute errors in the resulting score. The comparison
with no fallback uses zero seasonal relief in the gap.

| Test | Station-months | No fallback | Calibrated ERA5 |
|---|---:|---:|---:|
| Reserved regions | 4,476 | 2.04 | 0.70 |
| Reserved regions, months below 40% sunshine | 1,235 | 7.39 | 2.13 |
| Four geographic folds, eligible locations | 19,776 | 2.12 | 0.84 |
| Four folds, months below 40% sunshine | 5,686 | 7.36 | 2.64 |
| All stations, leaving unsupported locations alone | 20,076 | 2.16 | 0.90 |

We reserved 381 stations by entire 10° geographic blocks before calibration.
The grid covered 373 of them. Training excluded all reserved stations and
any station within 100 km of one, leaving 1,243 eligible training stations.
All twelve observations for each station stayed together. The final test
passed the [decision criteria](../evaluation/era5/README.md). Average absolute
sunshine-fraction error was 4.65 percentage points. Score error was at most
2.73 points in 90% of cases, and exceeded eight points in 1.01% of cases.

We also rotated the held-out blocks across the network. This broader check
includes stations used in development. The grid covered 1,648 of 1,673
stations. We refitted the fixed model to all eligible stations for release.
See the [full results](../evaluation/era5/validation.json) for the sample sizes,
biases, tails and performance within each band.

### Limitations

* Errors vary by region. The reserved southern group contained only 35
  eligible stations and averaged 1.91 points of error, down from 3.14. Across
  all four folds the southern average fell from 1.05 to 0.74. The sample is
  concentrated in the northern hemisphere.
* The transition from 25% to 40% sunny daylight is sensitive. Across all
  folds, its mean error was 3.00 points. In months below 40%, the model
  still gave 1.76 points too little relief on average. In sunnier months the
  average error was 0.11. These figures scale with the rider's sunshine
  importance and the forecast sky conditions.
* Holding the coefficients fixed and using two disjoint halves of the
  sampled hours changed the reserved scores by 0.36 points on average.
  Terrain, coastlines and persistent local cloud can differ within a grid cell.
* The 100 km station boundary can still produce a change in score. We sampled
  eight bearings around each station 10 m either side of the boundary.
  At 3,986 crossings from WMO coverage into a grid cell, the mean absolute
  change across the twelve months fell from 1.60 to 0.72 points. The 90th
  percentile fell from 8.43 to 2.89. This tests continuity only.
* Independent comparisons use different historical periods. At Seattle–Tacoma
  airport the model estimated 24.5% in December and 56.8% in July. The
  [NOAA table](https://www.ncei.noaa.gov/sites/default/files/2024-11/pctpos23.txt)
  reports 20% and 64% for 1965–1983. At Melbourne Airport the model estimated
  about 3.9 sunshine hours per day in July. The [Australian Bureau of
  Meteorology](https://www.bom.gov.au/climate/averages/tables/cw_086282.shtml)
  reports 4.4. Neither series was used to fit the model.

## Data and method

1. Sample [ERA5 hourly single levels](https://doi.org/10.24381/cds.adbb2d47)
   through [Google Research ARCO-ERA5](https://github.com/google-research/arco-era5).
   Use every year from 1991 to 2020. For each month and year take one of
   each UTC hour on 24 different dates, keeping local solar dates inside
   that month. This gives 8,640 global hourly grids, a 14.2 GB sample of
   262,992 hours in the full period.
2. [FDIR](https://developers.google.com/earth-engine/datasets/catalog/ECMWF_ERA5_HOURLY)
   measures direct energy on a horizontal plane during the preceding hour.
   Estimate direct normal irradiance using [solar elevation](https://www.gml.noaa.gov/grad/solcalc/solareqns.PDF)
   at six ten-minute midpoints. Count illuminated intervals at or above
   the [WMO threshold of 120 W/m²](https://codes.wmo.int/wmdr/ObservedVariableAtmosphere/_270).
   Use the same daylight calculation as the station importer, including leap days.
3. Fit the monthly sunshine fraction using beam intensity, time above
   three irradiance thresholds, solar geometry, terrain elevation and the
   annual cycle. The [offline pipeline](../evaluation/era5/README.md) pins
   inputs, checks the validation results and packs 246,240 points at 0.25°
   spacing. Each fraction is rounded to the nearest 0.004.
4. Prefer stations within 100 km. Elsewhere, interpolate between surrounding
   grid points and between the 15th of adjacent months. The grid covers
   land and nearby coastal cells from 66°S to 66°N. If any required corner
   is missing, keep the original sunshine penalty. This can happen on small
   islands, in open water or at high latitudes. WMO coverage remains valid
   at all latitudes.

## Attribution

Contains modified Copernicus Climate Change Service information (2026).
ERA5 hourly data on single levels from 1940 to present, Copernicus Climate
Change Service Climate Data Store, [dataset DOI](https://doi.org/10.24381/cds.adbb2d47),
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Ride On sampled,
calibrated and quantised the data. Neither the European Commission nor
ECMWF is responsible for this use.

WMO Member Nations (2023). [WMO Climatological Standard Normals for
1991–2020](https://doi.org/10.25921/800j-vn07), NOAA National Centers for
Environmental Information, TSUN min24 version 6.6. Data accessed 24 December 2026.
