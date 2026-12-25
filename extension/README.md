# Ride On for cycle.travel (Chrome and Safari)

**Every change goes into both Chrome and Safari unless told otherwise.** They share all of this
source; differences live behind `import.meta.env.SAFARI` and the per-browser manifest in
`wxt.config.ts`.

MV3 extension (WXT + Preact) that ranks your cycle.travel journeys by the best time to ride them,
using the Ride On API (v0.9.0). Design: handoff 3 (`design_handoff_ride_on_v2`), plus 4a (signed out).

- **Popup** — Rides (opens first), When (days, time window, default window), Preferences
  (distance and climbing for this search or as usual, auto-synced profile, forecast provider).
- **cycle.travel `/user/journeys`** — "Tracked routes" module, date · time button, per-row chips.
  Journeys are imported as GPX (with elevation) when tracked, and re-imported when edited on cycle.travel.
- **Weather attribution** from the results (Apple Weather logo, legal link and notice; "Powered by
  Met Office data") shows under the rides and in Preferences, not on the page.

## Run it

```sh
bun install          # the whole workspace: extension, web/app and packages/core
bun run build        # → .output/chrome-mv3, load unpacked at chrome://extensions
bun run dev          # watch mode with a fresh Chrome profile
```

The manifest key pins the ID to `gafikjcoeoddjgojefhmdpjkjpbhmjle`, so the sign-in redirect is
`https://gafikjcoeoddjgojefhmdpjkjpbhmjle.chromiumapp.org/ride-on`. It must be listed in the API's
`AUTH_CONFIG_JSON.clientRedirects`.

Builds target `https://api.ride-on.cc`; set `WXT_API_URL` to point elsewhere.

### Safari (macOS, iPhone, iPad)

Safari extensions ship inside an app: `safari/` is an XcodeGen project whose `RideOnExtension`
target runs `bun run build:safari` and copies `.output/safari-mv3` into the extension bundle. The
`RideOn` app finishes setup and delivers APNs ride notifications. On macOS it's one System
Settings-style window (handoff Safari v1, 1c; `safari/App/Mac/`): **General** shows whether Safari
runs the extension (`SFSafariExtensionManager`, rechecked whenever the app comes forward) and the
signed-in account, with **Sign Out**; **Notifications** holds this Mac's Ride alerts, Final forecast
and Sound switches; **Help** lists the setup steps. On iOS it's a one-screen guide with **Enable
notifications**. It has the main app's identity
(`com.danbarclay.rideon`, extension `com.danbarclay.rideon.Extension`), so these targets move into
`apple/app/project.yml` when the full app ships as an update to the same App Store record.

```sh
bun run safari       # WXT Safari build + xcodegen → open safari/RideOn.xcodeproj, run RideOn
```

Then on macOS: Safari → Settings → Extensions → tick Ride On (for unsigned local builds, first
enable Settings → Advanced → "Show features for web developers", then Developer → "Allow unsigned
extensions"). On iOS: Settings → Apps → Safari → Extensions → Ride On.

On macOS, Safari runs **every** registered copy of the extension at once. Each copy has its own
background, but they all share one `storage.local`. A copy built in another DerivedData folder, a
worktree, an archive or a `-derivedDataPath` scratch folder then fails the current copy's writes
(`SQLITE_BUSY` in Safari's log) and draws its own older Journeys strip, so a fix looks like it never
landed, and one copy can answer another's sign-in. So the `RideOn` target's last build phase
(`safari/unregister-stale.sh`) keeps only the copy it just built, and `archive.sh` hands Safari back
to the newest local build. Unregistering alone doesn't last: macOS registers a copy again while it's
on disk. So the script also deletes every other build's `RideOn.app` under `Build/Products`
(DerivedData, worktrees and `-derivedDataPath` folders, found through Spotlight and DerivedData);
that checkout's next build makes it again. Archives and other copies are only unregistered, so delete
any you don't need. After building some other way, run:

```sh
bun run safari:unregister-stale   # keep the newest non-archive build, unregister or delete the rest
pluginkit -m -A -D -v -i com.danbarclay.rideon.Extension   # list the registered copies
```

Safari drops the old copies within a minute. Then reload any open cycle.travel tabs, because the old
copies' content scripts stay in them until then.

Sign-in differences from Chrome (Safari has no `identity` API):

- The popup asks for `api.ride-on.cc` and `cycle.travel` access first, because Safari grants hosts per site.
- Sign-in opens a tab instead of a window. The API redirects it to
  `https://api.ride-on.cc/auth/browser/done`, which must be in `AUTH_CONFIG_JSON.clientRedirects`.
  There, `entrypoints/auth.content.ts` (Safari only) hands the code to the background, which
  checks `state`, exchanges it and closes the tab. The PKCE flow waits in IndexedDB, because Safari
  can unload the background while the rider signs in. Closing the tab cancels it. A done page whose
  `state` isn't this copy's flow (another registered copy's, or one reloaded after it finished) is
  ignored rather than reported as a cancelled sign-in.
- No manifest `key` and no `identity` permission. On iPhone the popup fills the sheet.
- Safari can't open the popup from a script, so the Journeys page's buttons (Sign in, the window,
  the forecast provider) open the popup page in a tab beside it. Chrome does the same when
  `action.openPopup()` refuses, for example without a focused window. Signing in on that page
  doesn't open the panel full screen: it says to close the page and go back to cycle.travel, with
  **Back to cycle.travel** to do it (`?from=<tab id>` names the tab to return to).

## Seasonal scoring

**Seasonal scoring** under **Ideal temperature** adjusts scores for [cooler weather](../docs/seasonal-temperature.md) and [limited sunshine](../docs/api.md#seasonal-sunshine).
The API uses local averages and recent daytime temperatures. It can halve the sunshine penalty while preserving the rider's Sunshine choice.
The switch saves only `temperature.seasonalTolerance` (`cooler-winters` or `none`) and refreshes rankings.
It starts off for profiles without a saved choice. The ideal range, cold sensitivity and minimum conditions stay unchanged.

## Prefer dry roads

**Prefer dry roads**, under Rain in Preferences (handoff v12), saves `preferDryRoads` to the profile and joins the surface water trial ([docs/dry-roads.md](../docs/dry-roads.md)). It is never sent with a search. After it saves, the rides dim and the Journeys page says **Updating your rides…** until the new ranking lands. Scores, order and Best pick are the API's: the extension never deducts points or shows the proposed score. With it on, the rain panel adds the departure's `roadConditions` (estimated or partial only): a headline, the rain in the last day, and a bar of surface water and dry stretches from start to finish (`ui/roads.ts`). The rain chip says **Surface water** in amber when the API applied it to the score, the rain is otherwise green, and the roads aren't mostly dry. `roadConditions` isn't in the generated contract yet, so `lib/types.ts` types the fields used.

## Ride notifications

The bell pins the displayed departure for your account. An off bell opens the alerts dialog (handoff v10, 29c): the rider picks which changes to hear about (rain, gusts over their limit, feeling colder than their range, a better time) and confirms; moving alerts from another ride says so first, and an on bell turns them off straight away, with Undo. The choices are kept per route on the device and go to the API once `GET /tracked-rides` advertises `capabilities.alertTriggers` ([brief v11](../docs/extension-api-brief-v11.md)). All devices share the same tracked ride, saved minimums and pause. Shortlist changes do not stop the pinned departure. The first confirm on an installation also turns its notifications on, in the panel and on the Journeys page alike, without opening anything else; the **Notifications** switch in Preferences, under Pause Ride On, does the same.

Once `GET /tracked-rides` advertises `capabilities.fixedDeparture` ([brief v13](../docs/extension-api-brief-v13.md)), alerts fix the ride's day and time (handoff v11, 30c/30d). The dialog shows the time as a pill and says it will stay put. The tile then keeps that departure instead of moving to the route's best one, and shows it as a pill. The pill, or the bell, opens a popover headed **Alerts on**: the time, **Notifications sent if** with the switches that are on, and **Scheduled notifications** with when the rider will hear from us. On the Journeys page's phone layout it opens as a card at the bottom. It closes on ×, Escape, a click outside or focus leaving, and focus goes back to what opened it. From there, **Change alerts** reopens the dialog to edit the switches on the same plan (`PATCH /tracked-rides/{id}`, only with `capabilities.alertEdits`), and **Turn off alerts** stops the plan with Undo. When the API finds a better departure on the same route, the tile offers it under the pill with **Move alerts**, which tracks it with the same switches, with Undo. When the API can't score the fixed time, the tile keeps it without a score and says why: the forecast doesn't cover it, the ride no longer fits in daylight, the route is gone or elevation is missing. API 0.40.0 advertises `fixedDeparture`; against an older API, all of this stays off. Tracking errors (`TRACKING_VERSION_CONFLICT`, `TRACKING_INACTIVE`, `RECOMMENDATION_UNAVAILABLE`) show in the rider's words (`TRACKING_ERRORS` in `lib/tracking.ts`), not the API's developer messages.

Chrome 121+ subscribes to Web Push. `notifications` is a required permission there, because the Journeys page can't ask for one. Safari can't ask for notifications itself, so the containing app owns them. While signed in, the extension checks in with the app over native messaging (`{type: 'account'}` with the owner, session token and email; production builds only), and the app registers the device for APNs. On Safari, turning on the **Notifications** switch in Preferences, or confirming the alerts dialog, sends `notifications: "on"` with the check-in. On macOS the handler turns on Ride alerts and Final forecast if no switch is on, then opens the app in the background (`rideon-notifications://enable`, hidden if it wasn't running), which asks macOS for permission and registers the Mac. On iOS the rider presses **Enable notifications** in the app. Turning the switch off sends `"off"`: the switches go off and the device unregisters. The Mac switches go to the API with the registration once `GET /push-devices/config` advertises `deviceAlerts` (API 0.39, [brief v12](../docs/extension-api-brief-v12.md)), and later changes `PATCH` it. The Mac app's **Sign Out** unregisters the Mac, ends the session (`POST /api/auth/sign-out`) and signs the extension out: at once over `SFSafariApplication.dispatchMessage` if it's running, otherwise at its next check-in (a `sign-out` request in the shared Keychain) or on its next API call (401). Taps open the latest tracked ride in the browser, with sign-in if needed. See [monitoring and push delivery](../docs/ride-monitoring.md#chrome-and-safari-delivery-api-v0370) for the policy, API, secure shared Keychain, server configuration and signing environments. Apple push needs a separate APNs key; WeatherKit credentials do not enable it.

## Test

```sh
bun run check        # Biome, tsc, unit tests (bun test unit)
(cd ../packages/core && bun run check)   # the wind, temperature, rain, road and format rules
bun run test:e2e     # Playwright with two independent mock APIs
```

Each Playwright worker starts a mock API on a free loopback port. Chromium maps
the test build’s `127.0.0.1:8787` to that port, leaving local development servers
alone. A fixture serves the Journeys page. Screenshots land in `test-results/`.

## Release

Chrome and Safari share the version from the `extension-v*` tags.

On PRs, `ci.yml` checks the affected units and runs Chrome E2E with four parallel workers on one runner.
Shared extension changes build the Safari bundle on Linux. Native inputs, dependencies
and build configuration also exercise Xcode on Apple Silicon. Reruns use Intel. On `main`, `extension.yml` builds and checks
both Chrome zips, uploading the `extension-zip` artifact. If source changed since the
last `extension-v*` tag (tests and docs don't count), it tags the next
patch version and publishes a GitHub Release with the zips. For a minor or major bump, raise
`version` in `package.json`; the higher one wins.

Store zips are built with `EXTENSION_VERSION=<v> STORE_BUILD=1 bun run zip`: the version is set
and the manifest `key` dropped. Releases also carry `*-chrome-unpacked.zip`, the same build with
the `key` kept: that's the one to load unpacked. Loaded unpacked, the store zip gets an ID from its
folder path, whose redirect the API doesn't accept, so sign-in fails. The first upload, listing copy and privacy answers are in
[STORE.md](STORE.md); the privacy policy is [PRIVACY.md](PRIVACY.md).

CI also builds the Safari container unsigned for macOS and the iOS Simulator. Signing and upload
are manual: `bun run safari:archive` (`safari/archive.sh`) archives both platforms at the latest
`extension-v*` version with a timestamp build number, and uploads them to App Store Connect for
TestFlight. See [STORE.md](STORE.md) "App Store (Safari)".

## API

Contracts: `docs/api.md`. Rankings are one `POST /recommendations` across the planned days, with
`previewDays: 7` for the day strip. The account's tracked departure, monitoring and pause are
shared through the API; notification permission and delivery registration belong to each
installation. The background service worker calls the API, while the popup and content script
message it and render the shared state in `storage.local`. Safari's companion also calls the
device-registration API using its private Keychain session.
