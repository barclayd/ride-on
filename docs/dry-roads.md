# Prefer dry roads

API v0.49.0 · Backend trial · `road-spray-experimental-v1`

A shower can stop before a ride and still leave enough water on the road to spray the rider. This optional estimate helps riders compare departures. It describes comfort and likely spray. It cannot establish grip, safety or an exact drying time.

**Continue to display the existing score and rank.** The trial reports a proposed deduction separately. The live algorithm stays at `comfort-v0.19`. Minimum standards, active rain comfort, previous scores and score-change badges keep their existing meaning.

## Frontend handoff

Read `user.settings.preferences.preferDryRoads` from `GET /users/me`. Use a single switch labelled **Prefer dry roads**, off by default, including on older profiles. Suggested supporting text is “See where roads may still be wet after rain and whether a later start could be drier.”

Save with `PATCH /users/me` using the current `user.version` as `expectedVersion`. The same settings work on `POST /users`. Unrelated patches preserve the switch. Saving makes no weather request.

```json
{
  "expectedVersion": 3,
  "settings": { "preferences": { "preferDryRoads": true } }
}
```

On `POST /recommendations` and `POST /recommendations/next-windows`, omit the preference to follow the saved setting. For a temporary choice, send `preferences.preferDryRoads` at the request root. Both boolean values work. Strings, numbers and null are rejected. A one-off request can look like this.

```json
{
  "routeIds": ["8d33089d-454b-46b6-8e29-4bde9cf11784"],
  "date": "2027-05-10",
  "riding": { "averageSpeedKph": 20, "window": { "start": "08:00", "end": "16:00" } },
  "preferences": { "preferDryRoads": true }
}
```

When off, the API omits `roadConditions` and makes no extra weather requests. When on, look for it on the departure object, including `rankings[].best`, `rankings[].alternatives[]`, a weather-only `partialAssessment` and `windows[].best` for next windows. A ride with no feasible or weather-assessed start may have no estimate. Keep this field optional. Refresh the recommendation when the switch changes even if the ordinary forecast is cached.

### Reading a departure

This excerpt shows a 60 km ride with a live score of 86. At 08:00 local time in London, 24 km may still cause spray. A later start leaves 12 km damp.

```json
{
  "departureAt": "2027-05-10T07:00:00.000Z",
  "score": 86,
  "roadConditions": {
    "modelVersion": "road-spray-experimental-v1",
    "experimental": true,
    "status": "estimated",
    "condition": "wet",
    "confidence": "low",
    "cyclingM": 60000,
    "distanceM": { "wet": 24000, "damp": 12000, "dry": 24000, "unknown": 0 },
    "bySurfaceM": {
      "paved": { "wet": 24000, "damp": 0, "dry": 24000, "unknown": 0 },
      "gravel": { "wet": 0, "damp": 12000, "dry": 0, "unknown": 0 }
    },
    "unresolvedSurfaceM": 0,
    "estimatedFraction": 1,
    "longestWetStretch": {
      "fromM": 6000, "toM": 30000, "distanceM": 24000,
      "arrivalAt": "2027-05-10T07:18:00.000Z"
    },
    "reasons": [],
    "minCompletedDryHours": 1,
    "meanRainLast24hMm": 4.2,
    "drying": "moderate",
    "evidenceThrough": {
      "earliest": "2027-05-10T07:00:00.000Z",
      "latest": "2027-05-10T09:00:00.000Z"
    },
    "scoringApplied": false,
    "appliedPenaltyPoints": 0,
    "proposedPenaltyPoints": 5.6,
    "proposedScore": 80.4,
    "nextDrierDeparture": {
      "departureAt": "2027-05-10T10:00:00.000Z",
      "wetM": 0, "dampM": 12000, "proposedPenaltyPoints": 0.4
    }
  }
}
```

The excerpt omits `roadConditions.source`. This includes `providerId` (`apple-weather`), `oldestRetrievalAt`, `refreshAt` and `attribution`. Display the [Apple logo, legal link and modification notice](apple-weather.md#access-cost-and-attribution) from `attribution`, even when the primary ride forecast comes from another provider. Respect the earlier of the road and ride forecast refresh times for a combined view. A null road refresh time means no reusable road estimate. Times are UTC instants. Display them in the rider's planning time zone.

| Field | Interpretation |
| --- | --- |
| `status` | `estimated` covers all cycling distance. `partial` covers some, `unknown` covers none, and `not-applicable` means there is no cycling distance. |
| `condition` | Worst estimated class across a complete ride. Emphasise distances so a short wet patch is distinguishable from sustained spray. Incomplete rides return `unknown`. |
| `confidence` | `low` for any estimate and `unknown` otherwise. The result is uncalibrated. `estimatedFraction` measures coverage, never a probability. |
| `distanceM`, `bySurfaceM` | Cycling metres by condition and original surface label, excluding transport. `unresolvedSurfaceM` includes missing and broad material labels, even where scenarios agree. |
| `longestWetStretch` | Longest continuous wet stretch, including its start time, or null. Distances use offsets along the original route. |
| `evidenceThrough` | Earliest and latest completed-hour cutoffs at passage. These describe the requested intervals, including any gaps. |
| `meanRainLast24hMm`, `drying` | Distance-weighted 24-hour rainfall and most recent completed hour's drying strength (`weak`, `moderate`, `strong`) over assessed sections. Both are null without evidence. |
| `minCompletedDryHours` | Smallest count of consecutive rain-free completed hours across assessed sections, capped at 72. Null without an estimate. Useful for comparing against a simple timer. |
| `proposedPenaltyPoints`, `proposedScore` | Trial values only. Both are null if any cycling metres are unknown. A missing live score also leaves `proposedScore` null. Never deduct these points in a client. |
| `nextDrierDeparture` | First later assessed start in the same day's search window meeting all configured minimums, with peak rain rate below 0.1 mm/h, no more wet distance, lower weighted exposure and a lower proposed cost. Null when none qualifies. A fixed departure evaluated alone has no later slots. |

Use `reasons` to explain uncertainty. `possible-dew` indicates possible condensation. `surface-uncertain` means the plausible materials agree, while `surface-disagreement` leaves distance unknown. `rain-during-arrival-hour` flags ambiguous shower timing. `freeze-or-thaw` withholds an estimate in wintry conditions. Other reasons include `sampling-limit`, `outside-coverage`, `incomplete-weather`, `incomplete-history`, `stale-weather`, `weather-unavailable`, `provider-unavailable`, `rate-limited` and `budget-exhausted`. Preserve known wet distance on partial rides and explicitly mention missing distance. Never interpret unknown as dry.

## Sections on demand

Use the existing authenticated app session for `POST /recommendations/road-conditions`. Calling this endpoint explicitly requests an estimate even when the saved switch is off. It never writes the switch or changes rankings.

```json
{
  "routeIds": ["8d33089d-454b-46b6-8e29-4bde9cf11784"],
  "departureAt": "2027-05-10T07:00:00.000Z",
  "averageSpeedKph": 20
}
```

Supply 1–12 unique owned route IDs and a present or future UTC departure. Pass the comparison speed (5–50 km/h) for consistent arrival times. Otherwise the API uses the saved speed or 20 km/h. A missing or foreign route gives 404. Invalid input, more than 12,000 cycling sections or a finish beyond the ten-day request window gives 400. A shorter actual forecast gives unknown distance in a 200 response.

The response contains `issuedAt`, `departureAt`, `averageSpeedKph` and `routes[]`. Each route includes `routeId`, `sourceHash`, `modelVersion`, `experimental`, `scoringApplied`, `appliedPenaltyPoints`, `source`, `summary` and `sections[]`. The summary includes the proposed penalty. Only a recommendation has the live score and candidate set needed for a proposed score and a later start. Check the geometry hash before overlaying a section. Reassessment uses fresh evidence and samples the supplied route set, so results can change when the route set or forecast changes.

```json
{
  "fromM": 6000, "toM": 6500, "surface": "unknown",
  "arrivalAt": "2027-05-10T07:18:45.000Z",
  "evidenceThrough": "2027-05-10T07:00:00.000Z",
  "condition": "unknown", "completedDryHours": 2,
  "reason": "surface-disagreement",
  "range": { "faster": "dry", "slower": "damp" }
}
```

## Model and limits

Intersect verified [surface evidence](api.md#route-surface-evidence) with riding legs. A plain GPX supplies geometry. Gaps and mismatched hashes leave the material unknown. Paved roads use a fast surface film. Gravel and compacted tracks retain some deeper moisture. Earth, dirt and grass retain more. Broad unpaved categories span those two responses and unknown sections span pavement through earth. Report a common condition only where the scenarios agree.

For each sample, carry rainfall through completed hourly intervals up to each section's midpoint arrival at constant speed. [WeatherKit hourly data](https://developer.apple.com/documentation/weatherkitrestapi/hourweatherconditions) starts each interval at `forecastStart`. A shower in the arrival hour could fall after passage, so its volume is excluded and that section stays unknown. Dew can raise a dry estimate to damp. Missing hours, a freeze or wintry precipitation in the preceding 72 hours, or expired evidence prevent a dry claim. The model cannot observe local shade, drainage or puddles.

The provisional film drains with a three-hour half-life. The slower store uses 72 hours. Drying increases with the sun's elevation, clearer skies, warmth and moving unsaturated air. Solar elevation incorporates latitude, season and time of day. The index is a proxy for drying. The separate [ground diagnostic](ground-assessment-api.md) retains its own provider, storage and model.

For complete coverage, weighted exposure is `(wetM + dampM / 4) / cyclingM`. Award up to eight penalty points proportionally through 60% exposure, then double the slope to reach eight at 80%. Add up to two points for the longest continuous wet stretch, rising linearly to 3 km. Sustained spray over at least 80% with a 3 km wet stretch would take 90 to 80. These thresholds are trial choices. Before changing live rankings, [calibrate](ground-calibration.md) against rider reports across routes and seasons, compare missed spray and false alarms against time since rain, and check comparable coverage and overlap with rain comfort.

## Weather costs and storage

Use the existing Apple credentials independently of the primary forecast. A comparison shares up to 24 sample points across all routes, dates and departures. Each route gets initial coverage before filling wider gaps. Sections over 8 km from a sample stay unknown. The returned grid location must be within a further 2 km.

A cold comparison adds one request per point for the last 72 hours and next seven days. Possible unsealed sections add three earlier blocks for 28 days of history. Later arrivals add a final request per point, subject to actual coverage. Four requests run concurrently with an eight-second road budget inside the comparison deadline. Extra requests have a separate trial ceiling of 4,000 per UTC day, shared across the deployment. Quota and authentication errors stop new upstream work. Existing scoring requests keep their usual horizon and provider selection.

The KV performance cache expires by Apple's expiry or one hour, whichever comes first. The D1 usage counter stores only dates and reserved calls. Ride snapshots and agent replays can include derived summaries. The trial creates no permanent archive of Apple hourly history.
