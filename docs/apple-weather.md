# Apple Weather provider

API v0.9.0 adds `apple-weather`, backed by the WeatherKit REST hourly product,
through the existing `ForecastProvider` contract. It uses the same route samples,
scoring, weather minimums and cache as Met Office. There is no Apple-specific
ranking algorithm. `comfort-v0.7` adds generic handling for full-hour averages;
existing Met Office samples and the reviewed calibration are unchanged.

From v0.10.0, [multi-day planning](planning-api.md) reuses horizon snapshots across
selected dates/windows and returns deduplicated attribution and retrieval bounds.

API v0.50.0 applies deductions in the optional [dry roads trial](dry-roads.md#weather-costs-and-storage) with separate hourly requests, cache expiry and usage limits. The provider settings below govern the primary ride forecast.

API v0.51.0 uses historical hourly forecasts for [adaptive temperature scoring](seasonal-temperature.md#recent-daytime-weather) when seasonal scoring is enabled and the route start has a local seasonal reference. This lookup has its own budget and leaves the primary forecast provider unchanged.

API v0.53.0 fills gaps outside HadUK-Grid with [WeatherKit monthly temperature statistics](seasonal-temperature.md#weatherkit-coverage-and-cost). The Worker requests `GET /api/v2/statistics/monthly/{latitude}/{longitude}?dataSets=temperature&start=1&end=12`. The response must contain all twelve monthly high and low pairs for the requested location, the 1970 baseline and current expiry metadata. Statistics timestamps use Unix seconds. The scoring response includes Apple Weather attribution even when a different provider supplies the forecast.

## Defaults and selection

New profiles, and requests without a saved profile, use strict Apple Weather with
deterministic values and retrieval-time freshness. Existing profiles keep their
persisted provider and forecast settings. No migration or named-user exception is
needed. Dan's production profile was checked before release: it explicitly selects
`met-office` with deterministic/model-run settings, which remain unchanged. The
separate reviewed v4 calibration profile selects BPF and also remains unchanged.

Authenticated clients use the [public provider-choice contract](weather-provider-choices.md)
from v0.14.0: `GET /weather-providers` returns Apple Weather and one Met Office
option. Read `user.weatherProviderId` for the current picker value. Save
`{ "settings": { "weatherProviderId": "apple-weather" }, "expectedVersion": 3 }`
with `PATCH /users/me`, or send top-level `weatherProviderId` on either
recommendation endpoint for a temporary choice. The API resolves the compatible
forecast representation and freshness policy; clients need not know those details.

The catalogue retains complete `recommendedSettings` pairs for compatibility.
Existing stored choices are not rewritten. Strict mode never spends Met Office
quota on an Apple failure; advanced ordered fallback remains explicitly opt-in.
The response's `weather.selectedProvider` supplies the display name, while actual
source/product evidence and attribution retain their existing detailed contracts.

## Verified mapping

Apple's [hourly schema](https://developer.apple.com/documentation/weatherkitrestapi/hourweatherconditions),
[metadata](https://developer.apple.com/documentation/weatherkitrestapi/metadata)
and a live London response were checked on 10 October 2026. Metric units and data
format version 1 are validated. Unknown extra fields are tolerated.

| Apple field | Internal meaning |
| --- | --- |
| `temperature`, `temperatureApparent` | Celsius at the start of the hour |
| `windSpeed`, `windDirection` | Start-of-hour wind; km/h converted to m/s; degrees **from** true north |
| `windGust` | Maximum over the following hour, km/h converted to m/s |
| `precipitationAmount` | Liquid-equivalent accumulation over the following hour, in mm; divided by one hour for the hourly mean rate in mm/h |
| `precipitationChance` | Occurrence probability during that hour, already a 0–1 fraction; no invented numeric threshold |
| `cloudCover` | Total cloud fraction over the hour, 0–1 |
| `conditionCode`, `daylight` | Provider-neutral sky category at the hour's validity time |
| `conditionCode` | Optional finer precipitation category, independent of sunshine weight; see the [condition-chip mapping](api.md#condition-chip-summaries) |

`forecastStart` begins each period. Hourly means, gusts and probability events retain
their forward hour bounds. Temperature is interpolated between adjacent hourly
readings; other instants retain the nearest-hour sampling rule. Apple's rate is
an hourly average, unlike an instantaneous intensity;
the normalized sample records that distinction. Snowfall is not relabelled as rain.

Clear daylight maps to sunny; mostly clear/partly cloudy maps to sunny intervals.
Night equivalents remain separate. Sun showers/flurries retain their explicit
visible-sun category while precipitation affects dryness independently. Wind/heat-only
codes and unknown future symbols do not imply clear skies. Missing gusts, direction,
precipitation information remains missing and may make a departure unassessable;
zero is never invented to complete the contract. Missing sky symbols stay unknown
but no longer block usable hours in `comfort-v0.10`. Their sunshine preference
contribution is neutral (0.5), disclosed by `sunshineAssessment` and the response
assumptions; reported sunshine factors/category shares remain null when incomplete.
Cloud cover is never substituted for visible sunshine.
The v0.15 precipitation description uses the same returned hourly payload and
adds no calls. Missing or unknown wet-type details use the rate/probability
fallback without becoming required weather evidence or changing scores.
Snapshots with unknown sunshine can be cached when every other supplied hourly
measurement is complete. Missing essential values or interior rows still prevent
caching; authentication, quota and transport failures are never retained.

Apple does not expose a verified model-run time. `forecastRunAt` is absent and
`unknown-model-run` remains visible, even when all requested hours are usable.
`reportedTime` becomes `issuedAt`; format version is not a forecast dataset version.
`expireTime` becomes `provenance.expiresAt`, and cache reads reject expired evidence
even within the date-dependent refresh interval (today 3 hours, tomorrow 6 hours,
later dates 12 hours). Retrieval freshness cannot establish model age.

## Access, cost and attribution

[Apple includes 500,000 calls per month](https://developer.apple.com/weatherkit/)
with an Apple Developer Program membership. This is a shared developer allowance,
not free unlimited usage or a per-user quota. A cold comparison makes one forecast
call per unique coordinate, with at most four concurrently. Compatible cached
results avoid calls; 401/403 and 429 stop queued work without automatic retries.
No paid WeatherKit subscription is enabled by this integration.

Clients displaying Apple weather must show the official Apple Weather trademark
and the legal data-source link. Use the `logo.lightUrl` / `logo.darkUrl` and `url`
provided in attribution metadata; these URLs came from Apple's
[`/attribution/en`](https://weatherkit.apple.com/attribution/en) endpoint. Preserve
the `notice` explaining that Ride On's derived assessments modify Apple data.
Forecast location provenance retains this metadata through cache reads. The API
does not proxy raw WeatherKit forecasts or disclose signing tokens to clients.

The extension renders provider selection. Its attribution footer was removed at Dan's request (12 October 2026), knowing Apple's terms require the mark and legal link. Its next API
integration should follow [planning and preference presets](planning-api.md).

## Server configuration

Follow Apple's [Services ID and key instructions](https://developer.apple.com/help/account/capabilities/create-a-services-identifier-and-private-key-for-weatherkit).
Any registered Services ID is eligible with a WeatherKit-enabled signing key.
The verified integration uses the existing Ride On Services ID and a separate
WeatherKit key; Sign in with Apple credentials are unchanged.

Store a JSON object containing `teamId`, `keyId`, `serviceId` and `privateKey`
(PKCS#8 PEM) as the `APPLE_WEATHER_CONFIG_JSON` Worker secret. Use a private local
file and pipe its contents to Wrangler, never put the key in command arguments:

```sh
bunx wrangler secret put APPLE_WEATHER_CONFIG_JSON < /path/to/private/weatherkit-config.json
```

For local development, set the same secret in ignored `.dev.vars`, on one line in
single quotes: double quotes turn the PEM's `\n` escapes into real newlines, which
breaks the JSON. Local riders default to Apple Weather, so this keeps local
scoring off the Met Office's daily quota. JWTs are signed
server-side using ES256, valid for 15 minutes, and shared across the locations of
one forecast request. Tokens travel only in the Authorization header to the fixed
Apple endpoint. Redirects are rejected and upstream errors are sanitized.

Tests use synthetic WeatherKit responses and ephemeral signing keys. MSW verifies
the actual Worker's JWT signatures and covers saved-profile defaults, switching,
strict/fallback behaviour, hourly alignment, missing data, expiry and attribution.
The live credential/normalization check is separate and consumed one forecast call;
it does not establish comparative forecast accuracy or full-library performance.
