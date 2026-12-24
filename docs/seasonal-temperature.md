# Adaptive temperature scoring (API v0.53.0)

The **Seasonal scoring** switch enables adaptive temperature scoring and, from API v0.52.0,
[seasonal sunshine scoring](api.md#seasonal-sunshine). The API preserves both
independent preferences under `settings.preferences.temperature`.

| Field | Values | Default | Intent |
|---|---|---|---|
| `coldSensitivity` | `standard`, `high` | `standard` | How much being below the comfortable range matters. |
| `seasonalTolerance` | `none`, `cooler-winters` | `none` | Adapt to local temperature and sunshine averages and recent daytime temperatures. |

Neither is inferred from an ideal range, sunshine weight, location, account or
month. Existing profiles resolve to the defaults without a database rewrite.
An unrelated partial edit preserves both choices. Invalid values (including
null) are rejected. A temporary recommendation override does not save a choice.

To turn on Seasonal scoring, send this patch with the current version.

```json
{
  "expectedVersion": 4,
  "settings": {
    "preferences": {
      "temperature": {
        "seasonalTolerance": "cooler-winters"
      }
    }
  }
}
```

Send this to `PATCH /users/me`, using the actual current version. The same
preferences object is supported by recommendation and next-window requests.
Read resolved choices from the existing user/settings and `resolvedPreferences`
responses. Editing the ideal range or minimum standards leaves these choices
alone. Existing seasonal users keep their choice automatically.

## Recent daytime weather

For each start with a seasonal temperature reference, Ride On uses the last 14 **completed** days in the
planning time zone, ending yesterday even for future ride dates. Each daily
mean uses the eight hourly temperatures from 09:00 through 16:00. These are
[Apple Weather](apple-weather.md) historical forecasts near the start, a proxy
for recent conditions. They do not measure the rider's personal exposure.
The chosen ride forecast provider stays the same.

The local seasonal maximum and its change from one month ago to one month
ahead determine how much weight to give recent days. In a cool, cooling season,
a week of colder weather can replace most of the influence of a warm spell.
In spring and summer, the older days keep more influence. For day index `i`
starting at zero for yesterday, the weight is `(1 − i / 14)^(14 / memoryDays − 1)`.
The 4–14 day parameter controls weighting. All 14 days must be complete.

Each section retains the local seasonal minimum adjustment of up to 6°C.
Within that adjusted band, the first 3°C of cooling cost nothing. An 8°C
drop can cost up to three points. Across the next 4°C below the adjusted
minimum the model blends into a stronger penalty capped at ten points.
The recent reference is capped at the rider's ideal maximum for scoring.
Distance, temperature importance and other score limits affect the final loss.
The larger of the legacy high sensitivity surcharge and the recent cooling
penalty applies. Warmer weather receives no extra bonus. Hard minimums,
the saved range and the heat screen are unchanged.

## Explaining an individual score

Clients choose when to show the optional `temperatureAssessment.adaptation`
on a departure. It is absent when disabled or temperature has zero weight.

* `status: "complete"` includes `recentC`, `deltaC` (distance-weighted ride
  temperature minus recent temperature), `normalMaximumC`, `seasonalTrendC`,
  `memoryDays`, inclusive local dates, retrieval and refresh times, and
  `source` with Apple Weather attribution. The reason is `warmer`, `similar`,
  `cooler` or `cooler-sections` when the mean hides local cooling.
* `status: "unavailable"` explains missing climate coverage, incomplete history,
  provider failure, rate limiting or budget exhaustion. The existing seasonal
  adjustment still applies wherever climate data is available.
* `explanation` is a short display string. `appliedPenaltyPoints` is the
  difference from scoring the same departure without recent cooling, after
  other deductions. It is zero when there is no impact and null when there is
  no final score. It is already included in temperature points lost.
  With road scoring, `penaltyBeforeRoads` allows comparisons when road data
  becomes unavailable and a previous score reached zero.

Nearby starts share two seven-day requests per 0.05° cell on a cache miss.
Daily means expire at the earliest of provider expiry, one hour and local
midnight. D1 counts up to 2,000 attempts per UTC day. Replays carry only
the derived assessment inputs, without the hourly series.

## Climate source and coverage

The bundled source is Met Office **HadUK-Grid v1.1.0.0**, **1991–2020** monthly
means of daily maximum and minimum air temperature, on its **12 km UK grid**. It is obtained
from the Met Office's public [Climate Data Portal dataset](https://www.arcgis.com/home/item.html?id=30bbaca9dbbd4f849252043788f37f41)
([source catalogue](https://catalogue.ceda.ac.uk/uuid/652cea3b8b4446f7bff73be0ce99ba0f)).

**Contains Met Office data licensed under the Open Government Licence v3.0.**
The [licence](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)
and provenance accompany the bundled data and API assessment. Source citation:
Met Office; Hollis, D.; McCarthy, M.; Kendon, M.; Legg, T. (2022), HadUK-Grid
Gridded Climate Observations on a 12km grid over the UK, v1.1.0.0 (1836–2021).

Each section uses its containing HadUK cell first. From API v0.53.0
(`comfort-v0.23`), sections outside that grid, including coastal gaps, can
use [Apple Weather historical averages](https://developer.apple.com/videos/play/wwdc2024/10067/).
The boundary follows data coverage. Ride On never assigns a distant UK cell
to a route abroad. Apple uses a longer reference period starting in January
1970, so values near a change of source can differ.

The local ride date determines the month in either hemisphere. Mean daily
highs interpolate between the 15th of each month, including across year
boundaries and leap years. The effective minimum falls by half the gap between
the saved minimum and this reference, up to 6°C. A 16°C preference and a 10°C
local reference give an effective minimum of 13°C. Hard limits stay fixed.
The reference is for daytime comfort. It cannot tell us how unusual 7°C is
at 8am. Neither dataset corrects for the route's precise elevation.

### WeatherKit coverage and cost

* Lookups need Seasonal scoring, positive temperature weight, a feasible
  departure and forecast evidence. They use the existing WeatherKit credentials
  independently of the selected ride forecast. UK-only coverage needs no
  monthly requests.
* Each uncovered 0.05° cell uses one WeatherKit v2 monthly statistics request
  for January to December. This is Ride On's sampling interval. It does not
  describe the resolution of Apple's model. Nearby routes, dates and departure
  times share results. Starts take priority, followed by the greatest distance
  ridden, up to 64 cells per comparison. Four concurrent lookups share a
  five-second time budget within the overall request deadline.
* D1 limits this supplement to 1,000 attempts per UTC day across all users,
  separate from the recent-history limit. Both consume the same Apple account
  allowance. Valid responses are cached temporarily in KV until Apple's
  expiry or 24 hours from the read time, whichever comes first. They also
  bound recommendation freshness. See the
  [WeatherKit terms, attachment 8](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/).
* If a cell is missing, expired, invalid or over budget, only its sections
  lose the seasonal temperature adjustment. Missing start coverage also
  disables recent-weather adaptation. A failure of recent history alone
  preserves usable monthly averages. Sunshine coverage is independent.
* The assessment identifies both sources on mixed routes. Score comparison
  keys include the reference version and covered fraction. Replay inputs
  include only the resolved values for the cells and date used. No annual
  tables are included in replays.

### Updating the UK bundle

The bundled normals require no network access. `api/scripts/import-seasonal-climate.ts` is an explicit
maintenance command, not a build/CI step. It validates the source's 1,707 cells,
records hashes of the downloaded maximum and minimum responses, and rounds coordinates to six decimals
and temperatures to three. It matches minimums by grid ID and verifies identical
geometry, complete months and minimum ≤ maximum. It refuses changes to the
existing maximums or geometry: those require a separate scoring/data review.
The maximum-only scoring version remains stable when adding display minimums;
a separate display version identifies the combined bundle. The scoring climate
version participates in score-baseline keys.

## Base temperature scoring since comfort-v0.19

The shared cold/hot preference curve now grows without a cap and accelerates
with distance from the saved midpoint. High cold sensitivity and seasonal
relaxation remain explicit. Extreme heat also limits the overall score
independently of the preferred range and temperature importance.

See [the evidence and decision record](cycling-comfort-evidence.md) for the exact
formula, heat-screen policy, scientific sources, calibration limitations and
wind/rain research. The older equations and replay results below describe the
previous algorithm; they are not current score guarantees. In particular, the
new high-sensitivity fixture narrowly favours 12°C sunny intervals over 8°C sun.

## Calculation before comfort-v0.19

Let `L` be the saved ideal minimum and `N` the local seasonal reference in °C.
With `cooler-winters`, lower the effective cold threshold by
`min(6, max(0, (L − N) / 2))` °C. Without an opt-in or usable climate cell, the
adjustment is zero. Never lower a hard minimum standard. The saved ideal band
and heat treatment are unchanged: every temperature inside the band is equally
comfortable, and cooler winters cannot make excessive heat acceptable.

For deficit `d = max(0, effectiveMinimum − forecastTemperature)`:

- `standard` retains the original linear cold loss `min(d / 10, 1)` and the
  existing 75% mean / 25% worst-section combination.
- `high` uses cold penalty `min(d / 10, 1) + 0.8 × (1 − exp(−d / 1.2))`.
  This applies an earlier loss of comfort as temperatures leave the ideal band,
  while retaining a gradual penalty for deeper cold. The loss is continuous.
  Average it across section distances and multiply by the normalized temperature
  weight and 100. At the model's constant speed this is also time weighting.
  Remove cold from the worst-section blend so a brief cold start is not counted
  again. Heat, rain, wind and sunshine keep their existing treatment.

The high setting can lose up to 1.8 times the normalized temperature share;
it deliberately increases cold importance without changing other saved weights.
Its displayed temperature comfort is `1 − coldPenalty / 1.8`, bounded 0–1;
the heat loss can still dominate. `factors.temperature` remains a 0–100 comfort
indicator, not a percentage of the final score. Zero temperature weight removes
all temperature score effects, while hard standards still apply. Final weather
scores remain 0–100. `pointsLost.temperature` recomputes the same departure with
both cold and heat idealized, including caps, route shares and ride history.

These constants are a versioned preference calibration, not a physiological
model. They are not inferred for other riders. No score is hardcoded for a
named route, month or departure time.

## Result explanation

Each assessed candidate adds `temperatureAssessment`:

- `coldSensitivity`, `seasonalTolerance`: the resolved choices.
- `idealRangeC: {minimum, maximum}`: the unchanged saved band.
- `effectiveMinimumC: {minimum, maximum}`: the range of adjusted thresholds
  across the route; uncovered sections retain the saved minimum.
- `seasonal.status`: `disabled`, `complete`, `partial` or `unavailable`.
- `seasonal.coveredDistanceFraction`: 0–1; zero when disabled.
- `seasonal.normalMaximumC`: the range of available seasonal references, or
  null with no coverage/disabled. This is not an observed forecast range.
- `seasonal.source`: version, reference period, statistic, source URL, licence
  and attribution. This is null when disabled or uncovered.

Actual `conditions.temperatureC`, forecast details and hard-standard failure
evidence always retain the forecast temperatures. UI score explanations should
use `pointsLost`, with the assessment describing why seasonal tolerance applied.

## Historical calibration evidence (comfort-v0.16)

The saved 14 October route-wide forecast replay, with the interviewed 16–32°C
band, temperature/wind/dryness/sunshine weights 0.15/0.40/0.20/0.25 and explicit
tailwind preference, gives:

| Saved example | Legacy score | High cold sensitivity + cooler winters |
|---|---:|---:|
| Horsham, 17 October, 08:00 | 83.67 | **72.15** |
| Horsham, 17 October, 10:00 | 82.36 | **71.78** |
| Richmond, 17 October, 09:00 | 82.86 | **71.93** |
| Identical Horsham 08:00 weather moved to 17 January | — | **80.74** |

These are cached replay results, not a fresh production forecast or a claim to
reproduce the later screenshot exactly. The January comparison shifts the same
weather to the same local departure time; it is not a January weather prediction.
Horsham stays ahead of Richmond, and its best October departure remains 08:00.
The January target concerns that same 08:00 ride, not the best January departure.

Synthetic tests also preserve: 8°C sunny over 12°C sunny intervals; 14°C sunny
intervals over 8°C sunny; equal comfort within 16–32°C; and a four-hour ride with
30 minutes at 7°C followed by 3½ hours at 13°C over four hours at 10°C. Raw private
route/forecast snapshots are not committed.

A second replay on 15 October used the current production route records and 31
cached forecast snapshots (32 route locations), with no upstream weather calls:

| Current route | Legacy best | Seasonal best | Best local departure |
|---|---:|---:|---|
| Horsham (Road), 90.4 km | 84.19 | **72.82** | 08:30 |
| Richmond | 83.50 | **72.54** | 09:00 |
| Potters Bar | 76.83 | **65.67** | 08:00 |
| Braintree | 69.64 | **58.18** | 08:00 |

For this newer Horsham snapshot, 08:00 scores **72.69**, still ahead of 10:00 at
**71.85**; 08:30 is narrowly better. Moving its identical 08:00 weather to January
scores **81.77**. The original order is preserved. Integer cards can still show
Horsham and Richmond both as 73; the unrounded scores determine the order.

Validation: 257 unit tests and 184 real Worker/D1/KV integration tests pass;
the earlier cached legacy replay retains all 31 departure results. A local
synthetic 12-route, five-day benchmark evaluated 720 candidates in 2.25s cold /
1.70s warm, with zero upstream requests when warm. These are end-to-end local
wall times, not production CPU measurements.

## Display-only monthly comparison (v0.35.0)

The bundle also contains `tasmin_hadukgrid_uk_12km_mon-30y_199101-202012.nc`
from **the same HadUK-Grid v1.1.0.0 dataset**, reference period and 1,707 cells.
The Met Office [minimum-temperature portal dataset](https://www.arcgis.com/home/item.html?id=8a5264910a71485593e5e8e1e8edfb87)
([query source](https://services.arcgis.com/Lq3V5RFuTBC9I7kv/arcgis/rest/services/Monthly_Min_Temperature_Observations_1991_2020/FeatureServer/6))
is bundled alongside the maximums, adding twelve values to each cell. Attribution
and licence are the same as above. No runtime network lookup is needed.

UK sections remain available for display independently of `seasonalTolerance`.
Elsewhere, the chart reuses monthly averages already fetched for scoring.
There are no additional calls for display. For the departure's local month, the covered sections'
raw monthly high and low values are distance-weighted and rounded to 0.1°C.
Unlike scoring, this comparison does not interpolate between mid-month anchors.
Without coverage there is no usual-temperature comparison. Partial routes
use only covered sections and report their covered distance fraction.

For local time `h` in hours, define:

```text
d(h) = 0                             when h < 5 or h > 21
       (1 − cos(π (h − 5) / 10)) / 2 when 5 ≤ h ≤ 15
       (1 + cos(π (h − 15) / 6)) / 2 when 15 < h ≤ 21
usualC = averageLowC + (averageHighC − averageLowC) × d(h)
```

This is a **monthly diurnal estimate**, not measured hourly normals. The returned
`method: monthly-diurnal-estimate` and fixed ±2.5°C display band make that explicit.
The resolved time zone determines local hours, including the repeated hour on
25 October 2026 in Europe/London. Clients use the API curve and display its source
attribution; they do not independently estimate it or apply an anomaly penalty.

`differenceC` compares duration-weighted air and usual temperatures. Air uses the
underlying section-by-section linear forecast; usual uses ten-minute trapezoids
before rounding. Unknown air evidence makes the difference unavailable. See the
[temperature/rain response contract](api.md#temperature-and-rain-along-the-ride-v0350).
The display lookup, minimum series, feels-like values and rain amounts do not
change `comfort-v0.17`, ranking, or minimum-standard calculations.
