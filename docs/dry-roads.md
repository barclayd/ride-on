# Prefer dry roads

API v0.50.0 · `comfort-v0.20` · Opt-in trial · `road-spray-experimental-v1`

A shower can stop before a ride and still leave enough water on the road to spray the rider. This optional estimate helps riders compare departures. It describes comfort and likely spray. It cannot establish grip, safety or an exact drying time.

**Display the returned `score` and rank directly.** Every rider who enables Prefer dry roads takes part in the trial. For a fully assessed ride the API deducts up to ten points before comparing departure times, routes and days. A drier start or different route can become Best pick. A rider who leaves it off gets the original comfort score.

## Frontend handoff

Read `user.settings.preferences.preferDryRoads` from `GET /users/me`. Use a single switch labelled **Prefer dry roads**, off by default, including on older profiles. Suggested supporting text is “Give rides a lower score when roads are likely to stay wet after rain.”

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

- `nextDrierDeparture` stays in the response, but the extension doesn't show it for now.
- Keep the Apple attribution in `roadConditions.source`. Where the extension shows it is still to be decided.
- Draw the bar using `stretches` and the full route distance. Merge wet and damp visually into “surface water”. Leave unknown and gaps blank. Do not rescale stretches against cycling distance.
- Show no adjustment note when `scoringApplied` is false. A complete dry assessment can have `scoringApplied: true` and zero points deducted.
- Use `lastRainEventMm` with `lastRainEndedAt` for copy such as “after 4 mm of rain overnight”. Localise the UTC time in the rider's planning time zone. Use general wording if the time is missing or ambiguous. The 24-hour mean can include several showers.

### Reading a departure

This excerpt shows a 60 km ride with an original score of 86. The returned score is 80.4 after a 5.6-point deduction. At 08:00 local time in London, 24 km may still cause spray.

```json
{
  "departureAt": "2027-05-10T07:00:00.000Z",
  "score": 80.4,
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
    "stretches": [
      { "fromM": 0, "toM": 6000, "condition": "dry" },
      { "fromM": 6000, "toM": 30000, "condition": "wet" },
      { "fromM": 30000, "toM": 42000, "condition": "damp" },
      { "fromM": 42000, "toM": 60000, "condition": "dry" }
    ],
    "stretchesTruncated": false,
    "longestWetStretch": {
      "fromM": 6000, "toM": 30000, "distanceM": 24000,
      "arrivalAt": "2027-05-10T07:18:00.000Z"
    },
    "reasons": [],
    "minCompletedDryHours": 1,
    "meanRainLast24hMm": 4.2,
    "lastRainEndedAt": "2027-05-10T06:00:00.000Z",
    "lastRainEventMm": 4,
    "drying": "moderate",
    "evidenceThrough": {
      "earliest": "2027-05-10T07:00:00.000Z",
      "latest": "2027-05-10T09:00:00.000Z"
    },
    "unadjustedScore": 86,
    "scoringApplied": true,
    "appliedPenaltyPoints": 5.6,
    "proposedPenaltyPoints": 5.6,
    "proposedScore": 80.4,
    "nextDrierDeparture": {
      "departureAt": "2027-05-10T10:00:00.000Z",
      "wetM": 0, "dampM": 12000, "proposedPenaltyPoints": 0.4
    }
  }
}
```

The excerpt omits `roadConditions.source`. This includes `providerId` (`apple-weather`), `oldestRetrievalAt`, `refreshAt` and `attribution`. The [Apple logo, legal link and modification notice](apple-weather.md#access-cost-and-attribution) remain available from `attribution` even when another provider supplies the primary ride forecast. The API limits the combined ranking's `weather.refreshAt` to the earlier forecast or road expiry. A null road refresh time means no reusable road estimate. Times are UTC instants. Display them in the rider's planning time zone.

| Field | Interpretation |
| --- | --- |
| `status` | `estimated` covers all cycling distance. `partial` covers some, `unknown` covers none, and `not-applicable` means there is no cycling distance. |
| `condition` | Worst estimated class across a complete ride. Emphasise distances so a short wet patch is distinguishable from sustained spray. Incomplete rides return `unknown`. |
| `confidence` | `low` for any estimate and `unknown` otherwise. The result is uncalibrated. `estimatedFraction` measures coverage, never a probability. |
| `distanceM`, `bySurfaceM` | Cycling metres by condition and original surface label, excluding transport. `unresolvedSurfaceM` includes missing and broad material labels, even where scenarios agree. |
| `stretches`, `stretchesTruncated` | Merged adjacent cycling sections of the same condition, ordered by original route offset in metres. Transport creates gaps. Above 128 stretches the API keeps the 128 longest in route order, flags truncation and leaves the others blank. Full totals and scoring are unchanged. Fetch sections for all detail. |
| `lastRainEndedAt`, `lastRainEventMm` | End of the latest completed rainy hour in the 72 completed hours before departure. The event includes consecutive hours with rain somewhere on the assessed route. The amount is distance-weighted across assessed cycling metres for that event. Both fields are null without rain or usable evidence. Hour boundaries estimate when rain ended. |
| `longestWetStretch` | Longest continuous wet stretch, including its start time, or null. Distances use offsets along the original route. |
| `evidenceThrough` | Earliest and latest completed-hour cutoffs at passage. These describe the requested intervals, including any gaps. |
| `meanRainLast24hMm`, `drying` | Distance-weighted 24-hour rainfall and most recent completed hour's drying strength (`weak`, `moderate`, `strong`) over assessed sections. Both are null without evidence. |
| `minCompletedDryHours` | Smallest count of consecutive rain-free completed hours across assessed sections, capped at 72. Null without an estimate. Useful for comparing against a simple timer. |
| `unadjustedScore` | Score for this departure after ordinary comfort and recent-ride adjustments, before road water. Retained with the final score in recommendation and tracking snapshots for calibration. |
| `scoringApplied`, `appliedPenaltyPoints` | True when the combined score and all cycling metres can be assessed. Deduct only the available points down to zero. A single unknown cycling section makes these false and zero, with the original score retained. |
| `proposedPenaltyPoints`, `proposedScore` | Compatibility fields. Equal to the applied deduction and final score when scored. Both are null with incomplete roads. When elevation is required but missing, a complete road estimate can still show a potential penalty, with both scores null and no deduction. |
| `nextDrierDeparture` | First later assessed start in the same day's search window meeting all configured minimums, with peak rain rate below 0.1 mm/h, no more wet distance, lower weighted exposure and a lower proposed cost. Null when none qualifies. A fixed departure evaluated alone has no later slots. |

Use `reasons` to explain uncertainty. `possible-dew` indicates possible condensation. `surface-uncertain` means the plausible materials agree, while `surface-disagreement` leaves distance unknown. `rain-during-arrival-hour` flags ambiguous shower timing. `freeze-or-thaw` withholds an estimate in wintry conditions. Other reasons include `sampling-limit`, `outside-coverage`, `incomplete-weather`, `incomplete-history`, `stale-weather`, `weather-unavailable`, `provider-unavailable`, `rate-limited` and `budget-exhausted`. Preserve known wet distance on partial rides and explicitly mention missing distance. Never interpret unknown as dry.

## Rankings, snapshots and alerts

The adjustment applies to every eligible departure before sorting, including alternatives, next windows and the exact departure for a tracked ride. Minimum standards still take priority. Any enabled tailwind priority uses the adjusted score. The active rain factor and `weatherScore` retain their existing meaning. When climbing matters and elevation is incomplete, the route stays unranked with `partialAssessment.score: null`. Do not infer elevation from a GPX that lacks it.

Assess coverage independently for each departure. A ride with uncertain roads can outrank one with a confirmed deduction. A change to rain in the arrival hour can remove a road deduction while ordinary rain comfort still applies. This is a known limitation of the trial.

Daily `previous` uses a matching setting, scoring eligibility, model, surface evidence and algorithm version. A stored score from the other setting cannot be compared. A first assessment returns null. Returning to a previously used setting can reuse a matching same-day score. Changing setting or eligibility restarts the shortlist badge reference quietly and clears a badge from the other basis.

Alert refreshes use the current saved preference. A temporary override affects that request only. A setting change quietly restarts the notification comparison. A coverage change quietly resets the score and better-time reference without suppressing independent rain, cold or minimum warnings. Subsequent changes use the adjusted score whenever eligible. The accepted snapshot stays immutable. When only one side includes a deduction, the tracked ride's comparison to that original snapshot uses both unadjusted scores.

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

The response contains `issuedAt`, `departureAt`, `averageSpeedKph` and `routes[]`. Each route includes `routeId`, `sourceHash`, `modelVersion`, `experimental`, `scoringApplied`, `appliedPenaltyPoints`, `source`, `summary` and `sections[]`. The summary includes the proposed penalty. The standalone endpoint has no ranking and always returns `scoringApplied: false` and zero applied points. Only a recommendation has the live score and candidate set needed for a proposed score and a later start. Check the geometry hash before overlaying a section. Reassessment uses fresh evidence and samples the supplied route set, so results can change when the route set or forecast changes.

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

For complete coverage, weighted exposure is `(wetM + dampM / 4) / cyclingM`. Deduct up to eight points proportionally through 60% exposure, then double the slope to reach eight at 80%. Add up to two points for the longest continuous wet stretch, rising linearly to 3 km. Sustained spray over at least 80% with a 3 km wet stretch takes 90 to 80. These thresholds are trial choices. Before any wider rollout, [calibrate](ground-calibration.md) against rider reports across routes and seasons, compare missed spray and false alarms against time since rain, and check comparable coverage and overlap with rain comfort.

## Weather costs and storage

Use the existing Apple credentials independently of the primary forecast. A comparison shares up to 24 sample points across all routes, dates and departures. Each route gets initial coverage before filling wider gaps. Sections over 8 km from a sample stay unknown. The returned grid location must be within a further 2 km.

A cold comparison adds one request per point for the last 72 hours and next seven days. Possible unsealed sections add three earlier blocks for 28 days of history. Later arrivals add a final request per point, subject to actual coverage. Four requests run concurrently with an eight-second road budget inside the comparison deadline. Extra requests have a separate trial ceiling of 4,000 per UTC day, shared across the deployment. Quota and authentication errors stop new upstream work. Existing scoring requests keep their usual horizon and provider selection.

The KV performance cache expires by Apple's expiry or one hour, whichever comes first. The D1 usage counter stores only dates and reserved calls. Ride snapshots and agent replays can include derived summaries. The trial creates no permanent archive of Apple hourly history.
