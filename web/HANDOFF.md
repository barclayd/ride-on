# app.ride-on.cc: handoff

This is where the web app stood on 29 December 2026, written for whoever picks it up next. v1 is
built and live, apart from passkeys, the map's hover card and the phone sheet's detents. The next job
is planning a ride for a day, deleting routes and a shorter footer, starting at
[Next steps](#next-steps-in-order).

Read it with:

- [`SPEC.md`](SPEC.md): the what and the why
- [`app/README.md`](app/README.md): how to run the app
- [`design/README.md`](design/README.md): the design source and how to edit it

## Where it stands

1. **The spec** is in `SPEC.md` (#288). It was written from the design interview with Dan.
2. **The v1 design is done**, and a copy is in `design/`. The project is a Claude artifact:
   [Ride On Web: app.ride-on.cc](https://claude.ai/artifact/Hbnu1Gv2sGsiuYxUUsZbci).
   - `Prototype.dc.html` is the interactive version, with a 13-step guide.
   - `Screens.dc.html`, `States.dc.html` and `Plans.dc.html` are the static boards.
   - Dan called the first prototype "excellent". On 24 December it gained what the extension and iOS
     had added since:
     - Satin gold scores
     - temperature, rain and road panels in the detail
     - Seasonal Scoring, limits by month, Comfortable Wind and Prefer Dry Roads
     - every remaining state: missing forecasts, the first load, signed out and no elevation
   - On 29 December it gained planned rides, deleting routes and the shorter footer (`Plans.dc.html`).

3. **The spike is built** in `app/` (#294). It's SPEC §14 step 5:
   - Remix 3.1 on Workers.
   - The BFF:
     - the `__Host-ro_session` cookie
     - the Apple and Google browser handoff, with PKCE
     - the `/api/*` proxy, which reaches `ride-on-api` over the `API` service binding
   - `cop()`.
   - An empty `MapShell` on the cycle map.

   Everything is verified locally except a full Apple or Google sign-in (see Gotchas).
4. **app.ride-on.cc is live** with the spike. It was deployed on 30 October 2026, as version
   `7c8a8607`.
   - The production `AUTH_CONFIG_JSON` now has the app's origin and callback.
   - The smoke checks pass:
     - `/` redirects to sign-in.
     - `/api/*` returns 401 without a session.
     - The Google start hop reaches accounts.google.com, which accepts the new callback.
   - A real Apple or Google sign-in still needs Dan in a browser ([After these](#after-these)).
5. **Screen 1 of the v1 screens is built**: the library on the map, in identity colours (#303).
   - `GET /api/library-geometry` is in `app/src/geometry.ts`. It fans out to
     `/routes/:id/geometry`, six calls at a time, and returns one FeatureCollection.
   - The client is split into:
     - `client/library.ts`, which loads the library
     - `client/geometry-cache.ts`, the IndexedDB line cache, keyed `routeId@version`
     - `client/slots.ts`, which assigns the colour slots and keeps them in localStorage
   - Sign-out sends `Clear-Site-Data: "storage"`, so the next person on the device doesn't see the
     last rider's lines or colours.
6. **Screen 2 is built**: the shortlist and scores, in the panel.
   - `client/board.ts` holds the screen's state: the library, the shortlist, the scores, the
     full-shortlist sheet and the undo toast. The panel, its overlays and the map share it.
   - `client/view.ts` turns that state into what the panel shows, as plain data. `view.test.ts`
     covers it.
   - `client/panel.tsx` has two client entries: `Panel` (search, best pick, shortlist, Doesn't Fit
     Your Window, library) and `Overlays` (the forecast pill, the full-shortlist sheet and the toast).
   - Shortlist edits show at once, then save with `PUT /api/route-selection`. On a 409 the edit is
     applied again to the server's newer list.
   - Hovering a row lifts its line on the map, and hovering a line lights its row.
   - Icons are inline `lucide-static` SVGs, and the tokens now have `--route-1` to `--route-12`.
7. **Screens 1 and 2 are live.** They were deployed on 30 October 2026, as version `cdad6479`.
8. **CI deploys the app.**
   - The `web` job in `ci.yml` selects affected tests and checks builds when their inputs change.
   - `web-deploy` ships changes to build inputs on `main`, tagged with the commit. It then checks that the
     edge serves that build's client bundle and that `/` and `/api/*` still need a session.
   - Both workflows also watch the files `build.ts` copies in: SharedUI's cycle map style and the
     extension's icons.
9. **Sign-in works and is redesigned.**
   - The Apple and Google buttons did nothing on app.ride-on.cc: Remix fetched the form post, and a
     fetch can't follow the redirect to the provider. The form now has `data-rmx-document` (see
     Gotchas).
   - The page is a glass card where the panel sits once you're in, over a still map of London's
     cycle network (`CycleMap backdrop`). It has the app icon and the two providers' own buttons and
     logos.
10. **Satin gold is built** (PR 2): `isGold` in `@ride-on/core/score` is the rule, and `.gold` and
    `.gold.live` in `app.css` are the look. PR 3's day strip and PR 6's score ring reuse them.
11. **The day strip is built** (PR 3).
    - `strip()` in `client/view.ts` turns `days[]` into tiles, `DayStrip` in `client/panel.tsx` draws
      them, and `board.chooseDay()` asks for a day.
    - A day you pick goes in `?day=`. `/` always opens on the best day, and an old link does too.
    - If a day's request fails, the strip goes back to the day the list still shows.
    - A rain-out is a day whose best ride fails the rain chance limit, as suggested below. It reads
      right on Apple Weather, but a low limit can put the umbrella on a day the best pick calls dry.
    - The map's credits sit clear of the strip and the phone's sheet.
12. **`packages/core` is built** (PR 4), and the extension and the web app both use it.
    - It holds `wind`, `temperature`, `rain`, `roads`, `conditions`, `score`, `format`, `types` and `api`.
      Import one at a time, such as `@ride-on/core/wind`. There's no build step.
    - The root `package.json` is a Bun workspace of `extension`, `web/app` and `packages/*`, with one
      `bun.lock`. `api`, `landing` and `maps/style` keep their own.
    - The panel now says "Sunny intervals" and "30% chance of rain", in the extension's words.
    - `client/library.ts` keeps its own fetch, which goes through the BFF.
    - Any change to `packages/core/src` releases the extension and deploys the web app when it merges.
    - CI's Bun is 1.4.0. If you change the lockfile with a newer one, check that
      `bunx bun@1.4.0 install --frozen-lockfile` still accepts it.
13. **Heights along a route are in the API** (PR 5, v0.55.0): `GET /routes/:id/elevation`.
    - The web reaches it at `/api/routes/:id/elevation`, and the route detail draws it.
    - `elevation` is null when the route has no stored line. A 503 means Open-Meteo failed, and
      asking again can work.
    - `attribution` has the credit to show in the detail's footer and in About.
    - `ELEVATION_MODE` in `api/wrangler.jsonc` turns it on.
    - The iPhone app still looks the heights up itself.
14. **The route detail is built** (PR 6), at `/routes/:id`, with every section of SPEC §7.2.
    - `detail()` in `client/detail.ts` turns a route and its ranking into everything the panel says, and
      `DetailView` in `client/detail.tsx` draws it. Look in the first for wording and in the second for
      markup.
    - `client/line.ts` measures and cuts the line for the map, `client/profile.ts` does the profile's
      arithmetic, and `client/calendar.ts` makes the calendar links. None of them touch the DOM.
    - The profile and the map share one place along the route, `board.scrub`, from 0 to 1. Moving on
      either one sets it, and both redraw.
    - Choosing a departure, the wind view and scrubbing are all local. None of them ask the API again.
    - The heights are kept beside the route lines in IndexedDB, under the same `routeId@version`.
    - Opening a route or closing it fits the map. Back and Forward put the map back where you left it.
    - A route off the shortlist shows its facts, its surface and Add to shortlist.
    - Two parts of the spec have no PR yet: the hover card on the map (SPEC §6.7) and the phone sheet's
      detents.
15. **Preferences and Pause are built** (PR 7), at `/preferences`, `/preferences/temperature` and
    `/preferences/wind`. Any other section shows the list. Passkeys are still to come.
    - `client/prefs.ts` holds the rules: the steps, limits, months and wording. `client/prefs.tsx` draws
      the three pages.
    - `board` makes the changes. It shows one straight away, sends it with `expectedVersion` once the
      rider stops, dims the scores and asks for new rankings. If something else has changed the profile
      (a 409), it fetches the profile again and puts the rider's change on top.
    - The API has gained `settings.units`, so °C/°F and km/h/mph are saved there too. Until a rider picks
      one, `client/units.ts` goes by the browser's region.
    - A weather setting that matches none of a menu's choices reads "Custom", and stays until the rider
      picks another.
    - While Ride On is paused, the list and the detail keep their facts, the lines go grey and there are no
      scores. Resume brings them back.
    - About holds every map and weather credit, so the map shows SPEC §5.1's single "© OpenStreetMap",
      which fades. The map behind sign-in keeps them all, as nobody can reach About from there.
16. **The remaining states are built** (PR 8): the first load, the banners, no ride fits, a failed forecast,
    a failed library, the empty library and signed out.
    - `client/states.tsx` draws them. `client/view.ts` picks the banner and holds the wording.
    - `client/saved.ts` keeps the last visit in IndexedDB: the routes, the shortlist and each day's
      answer. `scoringKey` in `client/prefs.ts` says which rider, settings and lines an answer is for, so
      a stale one is never shown as current. The panel says "Updated 2h ago" until fresh scores land.
    - `client/rerank.ts` moves the rows to their new places when the scores change the order.
    - A window from "no ride fits" lasts for the visit. It isn't saved to the profile, nor are its answers.
    - Try Again on a failed library reloads the page only when the page itself couldn't be served
      (`Down` in `pages.tsx`, still a 502).
    - `maxBounds` stops the map zooming out far enough to show all of `gb` clear of the panel, so the first
      load rests on Scotland and northern England.
    - A map behind a card keeps its credits at the top on a phone, where the card doesn't cover them.
    - The empty library offers **Add to Chrome** only. Add Safari's button once the App Store has a
      public listing.
17. **Download GPX is built** (PR 9): `GET /routes/:id/gpx` answers with the file, for the route's owner.
    - `routeGpx` in `api/src/routes/gpx-file.ts` makes it, for the web and for agents' `get_route_file`.
    - The detail shows the row when `geometryStatus` is `available`, scored or not. The browser fetches
      the file through `api()`, so a failure shows a message instead of a page of JSON.
18. **Deleting routes is built** (PR 12): Delete Route on a ride, and Edit Library at `/library`. The footer
    says "Updated 08:12" and nothing else (PR 11).
19. **When to Ride is built** (PR 13): a ride's own days, starts and window. `client/when.ts` draws it, and
    `Board` keeps its answers by route, day and window for the visit.
20. **Planning a ride is built** (PR 14). `client/plans.ts` says which plan goes where, and `Board` saves it
    and asks for its forecast.
    - A plan in the rider's usual window is saved with `window: null`, so it follows the profile.
    - The API answers with no routes for a day beyond the forecast. The web says "No forecast for this day
      yet" and keeps When to Ride on show.
    - The hover card isn't built, so its "Planned" isn't either.

## Decisions since the spec

`SPEC.md` was brought in line with these on 24 December 2026. Where a word or a layout still differs,
the prototype wins. Its scores and weather are made up, so the API always wins on numbers.

### Route identity colours replace the score bands

Dan asked to colour-code the routes, drop the score bands, and add a thin line so the user knows
which colour is which ride.

- **Twelve colour slots.** Each shortlisted route gets one of `--route-1` to `--route-12`, defined in
  `design/up/ride-on.css`.
- **How slots are assigned** (`addLib` and `swap` in `design/gen/proto-logic.js`):
  - A newly added route takes the lowest free slot.
  - It keeps that slot for as long as it's shortlisted.
  - In a swap, the route coming in gets the slot of the route going out.
- **Colour-blind safety:**
  - The first eight colours pass all-pairs colour-blind separation on the map.
  - Colours 9 to 12 rely on hover linking the line to its row.
- **Map lines vs panels:**
  - Map lines use the light-theme values in both themes, because the map stays light.
  - Panels use `var(--route-n)`, which is lighter in Dark Mode.
- **The thin line:**
  - The best pick card, each row and the glance card show a 3px rule in the route's colour beside
    the score (`.bar.rline`).
  - The detail's score ring also uses the route's colour.
  - A gold score doesn't change the rule under it.
- **Routes without a colour:**
  - Library routes that aren't shortlisted stay thin and neutral grey.
  - When paused, every route is neutral.
- **Scores still have words**, such as "Great · 82": the band thresholds survive as words only.
- **Neutral elements:**
  - Day strip bars and factor bars are neutral, and the selected day uses the label colour.
  - The verdict icons keep amber and grey.
- **What went with the bands:**
  - The focus-dimming veil (SPEC §6.4). Dan asked for the reduced-opacity map to go.
  - The map key's band chip (SPEC §6.5). The prototype's only map control is the appearance
    toggle.

### Satin gold from 90

- **When:** the score rounds to 90 or more. It's the same rule as the extension (handoff v13).
- **Where:** the number only, everywhere a score shows: the best pick, the rows, the detail ring, the
  departure tiles, the day strip, the glance card and the swap sheet.
- **Motion:** the light drifts on the best pick and the detail ring only. The rest hold still, and so
  do those two under `prefers-reduced-motion: reduce`.
- **Forced Colors** gets plain text.

### v1 is UK only

Dan, 24 December: "We can leave it to UK only for now". `maxBounds` in `map.ts` stays as it is. Routes
in other countries still list and score, but the map can't show them. SPEC §3 has them in Later.

### Elevation before GPX

Dan, 24 December: "We should do Elevation first. I think the app in the repo offers some UI already". So
the web draws the hills as the iPhone app does, and Download GPX comes last.

### One card says when to ride

On 29 December Dan asked to choose a day or a window for one ride, see its dates, and earmark it for a day
so that's "the main weather data that we see for that ride in particular".

- **When to Ride** takes over from Departure. It holds the ride's own days, starts, window and plan.
- **A plan is a day and a window**, not a start time, so the best start can still move as the forecast
  does. A fixed start with alerts is what tracking is for (v2).
- **Seven days ahead at most**, as that's what the strip shows.
- **`/` still opens on the best day.** Planned rides are listed under the top card, so they're never lost.

### Deleting has no Undo

The API deletes for good, so the web asks first and doesn't offer an Undo it can't keep. Removing a route
from the shortlist still has one.

### The footer only says when

Dan, 29 December: the footer "just says 'Updated' and then the time". The Met Office credit and the
retrieval time are in Preferences. Credits that must stay beside their data do: Apple Weather's, and
Open-Meteo's under the hills.

### Left out on purpose

- The extension's separate gust comfort slider. The gust limit covers it.
- iOS's Crosswind Sensitivity.
- Penalty points and the proposed score. Say what lowered a score, never by how many points.

### Other decisions

- **Liquid Glass with real refraction**, from `design/up/glass.js`.
  - It runs only in Chromium. The gate is `CSS.supports('backdrop-filter', 'url(#a)')` plus
    `navigator.userAgentData`: Safari and Firefox accept the syntax but don't draw it.
  - Everywhere else gets the frosted base.
  - The Reduce Transparency, Increase Contrast and Forced Colors fallbacks still win.
  - There's no hard performance floor.
- **The keyboard and power-user layer** is deferred to its own spec. Dan: "let's add that
  separately".
- **The design lives in a Claude artifact**, since standalone claude.ai/design closed on
  14 December 2026. `design/` is the repo's copy.
- **The production app is Remix 3.** Dan: "very happy for you to build the production version in
  remix 3".

## Next steps, in order

v1 is built, and so are the three things below, in PRs 10 to 14. What's left is under "After these". Dan
asked for them on 29 December and they're drawn on `Plans.dc.html`, boards 7a to 8e:

1. A shorter footer.
2. Deleting routes from the library.
3. Planning a ride for a day, with its own riding window if it needs one.

One PR each, in this order. Each one is useful on its own.

| PR | Branch | What it delivers | Boards | Needs from the API |
|---|---|---|---|---|
| 10 | `docs/web-plans-design` | This document, the spec and the design source | | |
| 11 | `fix/web-footer` | The footer says "Updated 08:12" and nothing else | 1a, 3a | |
| 12 | `feat/web-route-delete` | Delete Route, and Edit Library | 8a–8e | `feat/route-delete` |
| 13 | `feat/web-when-to-ride` | A ride's own days, starts and window | 7a, 7d, 7e, 7h, 7i | `feat/route-plans` |
| 14 | `feat/web-plans` | Planning a ride, and planned rides on home | 7b, 7c, 7f, 7g, 7j, 7k | `feat/route-plans` |

Merging deploys, so show Dan each PR running locally first.

Port the look from `design/`, never the scoring. In `proto-logic.js`, `scoreOn`, `starts` and `SHIFT` are
made up. The API answers all three.

### What the API adds

A separate agent is building this on the two API branches above, so don't change `api/` here. Before merging
a PR that needs one, check that it's on `main` and in `docs/api.md`. The API refuses fields it doesn't know,
so sending `displayOnly` early would break every score. If the API doesn't do what this says, tell Dan.

| Endpoint | What it does |
|---|---|
| `DELETE /routes/:id` | 204. A second try, or someone else's route, is 404 `ROUTE_NOT_FOUND`. |
| `GET /route-plans` | `{ "plans": [{ "routeId", "date", "window", "updatedAt" }] }`, without days that have passed |
| `PUT /route-plans/:routeId` | `{ "date": "2026-10-25", "window": null }` answers 200 with `{ "plan": … }`, the same shape as in the list. It replaces any plan the route has. |
| `DELETE /route-plans/:routeId` | 204, whether or not there was one |
| `POST /recommendations` | Takes `"displayOnly": true`, for an answer that's only going on screen. It defaults to false. |

- **Deleting a route** takes it off the shortlist, whose `version` goes up by one. Its plan goes too, and a
  ride tracked on it stops being tracked.
- **A plan is for a shortlisted route.** When the route leaves the shortlist, the API drops the plan.
- **`window`** is `null` for the rider's usual one, `"daylight"`, or `{ "start": "10:00", "end": "15:00" }`.
  `null` follows the profile, so changing the usual window moves the plan with it.
- **Errors from `PUT`:** 404 `ROUTE_NOT_FOUND`, 422 `ROUTE_NOT_SHORTLISTED`, and 422
  `PLAN_DATE_OUT_OF_RANGE` unless the date is today to today+6 in the profile's time zone.
- **Plans have no version.** The last write wins.
- **With `displayOnly`:**
  - a ride tracked on the phone isn't fixed to its departure, so there's no `trackedDeparture` or
    `betterDeparture`
  - `recommendationId` and every `recommendationRef` are null, and `trackingAvailability` is `unavailable`
  - everything else is the same, score changes included

### PR 11: the footer

Dan, 29 December: "Let's also change the footer so it just says 'Updated' and then the time." The rest
goes in Preferences.

- **Home and the detail** say "Updated 08:12", or "Updated 2h ago" for a saved answer. Drop "forecast
  retrieved" from `footer.updated` in `client/view.ts`.
- **Leave out the Met Office's line only.** `footer.attribution` keeps every other provider's, because
  some must stay with the forecast:
  - Apple asks for its mark and legal link wherever Apple Weather data shows. The API lists it when Apple
    is the provider, when Met Office runs out of calls and falls back to Apple, and when Seasonal Scoring
    used Apple's temperatures. Draw it with `mark()`, as the road block does.
  - Taiwan's CWA line has its licence in it.
- **Preferences → Weather** gains a "Forecast Retrieved" row with `weather.retrieval.latestAt` as a time.
  Leave the row out when there's no answer, such as while paused.
- **Preferences → About → Met Office** becomes "Powered by Met Office data. Contains Met Office data
  licensed under the Open Government Licence v3.0." The first sentence is new there, and DataHub's terms
  ask for it somewhere in the app. The second is live today and has to stay: it covers the usual
  temperatures, which come from HadUK-Grid.
- **The detail's elevation credit** moves up under Along the Route, beside the chart it's for.

### PR 12: deleting routes

**Delete Route** is the last action in every ride's detail, in red. "Remove from Shortlist" is now a plain
accent action, so there's only one red one.

**Edit Library** is for clearing out several:

- "Edit" sits in the Library header, and stays while Ride On is paused. The header shows even when every
  route is shortlisted, with "Every route is on your shortlist."
- It opens at `/library`, so Back closes it. Add the page to `routes.ts` and `worker.tsx`, as
  `/preferences` has.
- Every route is there, A to Z, with where it is: "Planned for Sun 25 Oct", "On your shortlist", or its
  source. Search still filters, and ticks survive a search.
- Done leaves without deleting. The day strip hides.
- **On the map** every line goes grey and the ticked ones turn `#d70015`. Clicking a line ticks its route.
  It needs a `ticked` feature state beside `on`, and `map.on('click')` has to call the tick.

**The question** goes in `Overlays`, like the swap sheet, with focus on Cancel and Escape to back out:

- Title: "Delete Box Hill via Leatherhead?" or "Delete 2 routes?"
- Always: "This removes it from Ride On on all your devices, and you can't undo it."
- With a plan (from PR 14): "Its plan for Sun 25 Oct goes too."
- From cycle.travel: "It stays on cycle.travel, so you can add it again."
- The exact words for one and for several are in `ask` in `proto-logic.js`.

**Deleting waits for the API**, as pausing does, because there's no Undo to fall back on:

1. Queue it behind `#writes`. A shortlist write that still names a deleted route gets a 404.
2. Send one `DELETE` per route, six at a time. Count a 404 as deleted: another device got there first.
3. Read `GET /route-selection` for the new version.
4. Drop the routes from `library` and the shortlist, go home and say "Deleted 2 routes". If the shortlist
   changed, score it again.
5. If some fail, keep those and say "Couldn't delete 1 route. Try again."

**When another device deletes a route**, this one can still ask for its score, and
`POST /recommendations` answers 404 `ROUTE_NOT_FOUND` for the whole list. Fetch the library and the
shortlist again, then ask once more. Today it reads as a failed forecast.

### PR 13: When to Ride

It takes over from Departure, and answers "when should I do this ride?" on its own.

**One request** fills the card and the page:

```json
{
  "routeIds": ["…"],
  "days": { "kind": "range", "start": "DAY", "end": "DAY" },
  "previewDays": 7,
  "riding": { "window": { "start": "10:00", "end": "15:00" } },
  "displayOnly": true
}
```

- With one route asked for, `days[]` is that ride's own week, so `strip()` draws it as it draws home's.
- `best` and `alternatives` are the starts on that day. Leave `riding` out for the usual window.

**What's in the card**, in order:

- The seven days. A rain-out keeps its umbrella and can be chosen, as on home.
- Up to four starts, best first. Choosing one still changes everything below it.
- **Ride window**, which opens to Usual, Any daylight or Own times. Own times are Leave after and Back by,
  in half hours. They can't cross.
- If the rider's usual window is already daylight, leave out Usual: it would say the same thing twice.

**Which day it opens on:** the ride's plan, or else the day the list is on.

- Keep the open ride's day and window apart from the list's `day`. Choosing a day here must not re-rank
  the list.
- `/routes/:id?day=` holds the open ride's day. Going back to `/` restores the list's own `?day=`.
- The two are often the same day. Then show the ride from the list's answer straight away, and only the
  week waits. Keep answers for the visit by route, day and window, under the same `scoringKey`.

**Things to get right:**

- `board.ride`, `detail()` and the wind on the map all read `board.recs`. They need the open ride's answer
  instead.
- "Best pick" still comes from the list's answer. On its own, every ride is its own best pick. Show the
  pill only when the day and window match the list's.
- The date goes in the departure line ("Sun 25 Oct, 09:30 → ~12:20"), as it's no longer the list's day.
- The day strip hides while a ride is open, so there's one set of days on screen.
- **A ride that doesn't fit** keeps the card and offers **Try Any Daylight**. Its days say "No fit", in the
  strip's own words, where the board draws a dash. If the window is already daylight, there's no button.
- Off the shortlist, or paused, there's no card.
- **Send `displayOnly` with every request**, home's included:
  - Today a ride tracked on the phone keeps its tracked time whatever day is asked for, and home's rows show
    that as if it were the list's day.
  - It also stops the web using up the references the phone needs for tracking.
  - When tracking comes to the web (v2), home stops sending it.

### PR 14: planning a ride

A plan is a day and a window. It isn't a tracked ride, which has an exact departure and alerts.

**In the detail**, the card's last row is the plan (`planBtn` in `proto-logic.js`):

| The ride | What it shows |
|---|---|
| Not planned | **Plan for Sun 25 Oct** |
| Planned, on its own day and window | "Planned for Sun 25 Oct" and Remove, with a "Planned" pill at the top |
| Planned, on another day | The same line, and **Move Plan to Sat 24 Oct** |
| Planned, same day, another window | The same line, and **Update Plan** |

Planning moves the list to that day. It shows at once and saves behind it, and a failure puts it back with
"Couldn't save your plan".

**On home**, a planned ride shows its own day and window, whatever day the list is on:

- **On its day**, it's the top card, with "Planned · Sun 25 Oct" where "Best pick" goes.
- **On other days**, it's under **Planned**, between the top card and the shortlist, with its date.
- Soonest first. With two on the same day, the higher score gets the top card and the other stays under
  Planned.
- It leaves the shortlist's rows and Doesn't Fit Your Window. It still counts in "12 of 12".
- Its day on the strip has a dot in the route's colour, and the label says "Box Hill via Leatherhead
  planned".
- `/` still opens on the best day.

**Where the numbers come from:**

- Keep asking for the whole shortlist, planned rides included, so the strip still has every ride's best
  day.
- A plan on the list's day, in the usual window, is already in that answer.
- For the rest, ask once per day and window with those `routeIds`. Most riders will have one.
- If the API's pick is a planned ride, the best pick is the next one in the API's order. It's "Best
  available" if that ride is below a limit or couldn't be checked. Never re-sort the list.
- Ask again when the main answer would: a preference, the provider or `refreshAt`.
- Save the plans and their answers with the visit, so Planned paints straight away.

**Rows without a score** say why: "Checking the forecast…", "Couldn't check the forecast", the API's
`verdict.reason`, or "No forecast for this day yet" for `outside_forecast_horizon`.

**Plans and the shortlist:**

- The API drops the plan when a ride leaves the shortlist. Undo puts back both: the shortlist first, then
  the plan.
- The swap sheet doesn't suggest a planned ride, unless every ride is planned.
- Pausing hides plans and keeps them.
- Edit Library and the delete question now mention plans (PR 12).

### After these

- **The iPhone app's Delete Route** is already in `RoutesView.swift`, disabled until the API can delete a
  route. It's only in the "…" menu beside the library, so ask Dan where it goes on a closed phone. Use the
  web's question.
- **Plans on the iPhone and in the extension.** `GET /route-plans` is there for both, but neither is
  designed.
- **Planning further ahead** than seven days.
- **Checking sign-in:** Apple, Google, sign-out and `/api/*` with the session need a real account, so finish
  them whenever Dan has a browser open.
- **Web Analytics**, which Dan switches on in Cloudflare.
- **The design system seed:** drop the veil and band tokens from `design-system/tokens.css` once
  nothing uses them. The verdict icons in `app.css` still use `--band-fair` and
  `--band-not-recommended`.
- **Publish the `maps/style` web build** to maps.ride-on.cc. This is outward-facing, so confirm with
  Dan first. Once it's live, the app stops copying SharedUI's style.
- **The dark cycle map** (SPEC §6.6).
- **The iPhone app:**
  - It shows Open-Meteo's heights without crediting Open-Meteo or Copernicus. Add both to
    `MapCreditsView.swift`.
  - It can use PR 5's endpoint instead of looking the heights up itself.

## How v1 was built

PRs 1 to 9, all merged by 25 December 2026. These notes say why each one works as it does.

| PR | Branch | What it delivers |
|---|---|---|
| 1 | `docs/web-v1-design` | This document, the spec and the design source |
| 2 | `feat/web-satin-gold` | Gold scores and the Best pick / Best available pill |
| 3 | `feat/web-day-strip` | The seven-day strip |
| 4 | `chore/core-package` | `packages/core`, shared with the extension |
| 5 | `feat/route-elevation` | Heights along a route, from the API |
| 6 | `feat/web-ride-detail` | The route detail |
| 7 | `feat/web-preferences` | Preferences and Pause |
| 8 | `feat/web-states` | The remaining states |
| 9 | `feat/route-gpx` | Download GPX: the API endpoint and the button |

Port the look from `design/`, never the scoring:

| From | To |
|---|---|
| `up/ride-on.css` and `up/proto.css` | `app/public/app.css`, with new tokens in `design-system/tokens.css` |
| `up/map/live.js` | layers in `app/src/client/map.ts` |
| `up/glass.js` | a client entry that calls `watch()` |
| `gen/proto-logic.js` | the panel's views and wording |
| `data/fixtures.js` | the test fixtures |

These parts of `proto-logic.js` are stand-ins for the API. Don't port them: `scoresFor`, `ROADS`,
`RAIN`, `gustOf`, the usual-temperature curve, and the points it adds or takes off for wind, season and
road surface.

### PR 2: Satin gold on the live panel

- Add these to `design-system/tokens.css`. The last four rows are for PR 6, so they can wait.

  | Token | Light | Dark |
  |---|---|---|
  | `--gold-top` | `#9c6f00` | `#f0cb58` |
  | `--gold-foot` | `#7f5900` | `#d8a72a` |
  | `--gold-lit` | `#e2b03e` | `#fff3c4` |
  | `--water-bg`, `--water-fg` | `#fbefe2`, `#8a4b17` | `rgb(255 159 64 / 0.18)`, `#ffc58a` |
  | `--rain-bg`, `--rain-fg` | `#e3edf5`, `#2f5f8a` | `rgb(100 181 255 / 0.18)`, `#9ccfff` |
  | `--road-water`, `--road-dry` | `#3f7f9a`, `#cfe0b0` | `#62abc9`, `#4d5f36` |
  | `--usual` | `#d9e4e6` | `rgb(140 170 180 / 0.28)` |

- Copy `.gold` and `.gold.live` from `ride-on.css`.
- The pill's words come from `recommendation.kind`: `best_pick` or `best_available`.

### PR 3: the day strip

- **One request per selected day** fills both the strip and the list:

  ```json
  { "routeIds": ["…"], "days": { "kind": "range", "start": "DAY", "end": "DAY" }, "previewDays": 7 }
  ```

  - The strip comes from `days[]`: `quality`, `best`, `availability`, `availabilityReason`,
    `selected`.
  - The list comes from `rankings` and `unranked`.
- **The first load has to find the best day first.** Ask for a range of today to today+6, take the
  highest `quality` in `days[]` (the earliest wins a tie), then ask for that day. A seven-day response
  ranks each route once, on its best day, so it can't stand in for one day's list.
- `board.ts` sends `days: {kind: 'preset', preset: 'next'}` today. Replace it.
- **Never merge or re-sort results.** The API puts rides within the limits first, so a lower score can
  rank higher.
- `scoreChange` compares like with like: its baseline belongs to one plan (days and window).
- **Which days can't be selected:** `availability: none` and days with no feasible ride. Use the
  extension's words from `@ride-on/core/conditions`: Not yet, No fit, Passed, No data.
- **A rain-out** shows an umbrella and a stub, and stays selectable. The API has no rain-out flag. The
  suggestion is a day whose `best.standards.failures` includes the rain chance limit. Check it reads
  right on real data.
- The day goes in `?day=` (SPEC §4).
- **One small map fix goes with this:** `camera()` in `map.ts` fits every library line, so a single
  route abroad pulls the opening view out to all of Great Britain. Skip lines outside `gb`. If that
  leaves none, rest on `gb`.

### PR 4: `packages/core`

SPEC §12.2 has the plan. The detail needs it, because the extension already has every hard part, with
unit tests:

- `rainPanel`, `roadsPanel`, `rainChip` and `roadHeadline`
- `temperaturePanel` and `windPanel`
- the formatters in `format.ts`, and the types in `lib/types.ts`

They're pure TypeScript with no browser APIs. Things to get right:

- Keep shared inputs in `.github/ci/plan.mjs`, `web-deploy.yml` and `extension.yml` in sync.
  Core tests run once per PR. Changes to the shared source and root lockfile reach both clients.
- The extension's look and behaviour mustn't change. Check Chrome and Safari.
- Where the extension's wording differs from the prototype's, use the extension's.

### PR 5: heights along a route (API)

The iPhone app already draws the hills, but it looks the heights up itself. Its own code says to move
that behind the API once it needs caching (`ElevationService.swift`). The web needs that now.

`GET /routes/:id/elevation` goes beside `/geometry` and `/surface` in `api/src/http/library.ts`:

```json
{ "routeId": "…", "version": 3, "elevation": { "heightsM": [12, 14, 15], "attribution": {} } }
```

- **What it returns:** 100 heights, evenly spaced by distance. The first is the start and the last is
  the finish.
- **Where they come from:** Open-Meteo's elevation API, sampled along the stored line. The app takes
  101 points, which costs a second request, and uses the nearest stored one. Stored lines drop the
  points on straight roads, so the API measures between them instead.
- **It works for every route**, including the ones already saved and uploads with no heights in the
  file. Nothing needs importing again, and there's no migration.
- **Cache it for good.** The ground doesn't move. Put it in the `WEATHER_CACHE` KV under a hash of the
  line, with no route ID, no owner and no expiry. `forecastCache` always sets an expiry, so it needs
  its own `put`.
- **When there's nothing to show:** `elevation` is null if the route has no stored line. If Open-Meteo
  fails, answer 503 and cache nothing.
- **Don't use these heights for `ascentM` or for scores.** 100 points miss the short climbs.
- **Terms:** Open-Meteo's free service is for non-commercial use, under 10,000 calls a day. Gate it as
  `GROUND_EVIDENCE_MODE` does. Open-Meteo and Copernicus both need a credit wherever it shows.
- **Never log the coordinates.**
- Then run `bun run contracts:generate`, and update `docs/api.md` and the API version. Merging deploys
  the API, which the iPhone app and the extension use too.

### PR 6: the route detail

The order of the sections is in SPEC §7.2, and boards 2b to 2i show each one.

- **Data:** `best`, plus up to three `alternatives`. Each has `rideHours`, `skyConditionShares`,
  `windStretches`, `temperatureAlongRide`, `factors`, `drawbacks` and, for dry roads, `roadConditions`.
- **Factors:** a null factor isn't shown. iOS has a sentence for each, in `factors()` in
  `apple/Packages/Services/Sources/Services/RideBoardLoader.swift`.
- **Surface water:**
  - `roadConditions` is only there when Prefer Dry Roads is on. It isn't in the generated contract, so
    use the extension's type.
  - Show the section for `estimated` and `partial`. Unknown stretches stay blank, never dry.
  - The Surface water chip shows only when all three are true: `scoringApplied`, the headline isn't
    "Mostly dry", and no hour has a 40% chance of rain or more.
  - Apple Weather's mark and legal link are required with it: `roadConditions.source.attribution`.
- **Along the Route** copies the iPhone app's `RouteProfile`
  (`apple/Packages/Features/Sources/SharedUI/RouteProfile.swift`), and sits after Departure as it does
  there:
  - The hills are the accent, with a dot and a label on the highest point. The top of the scale is the
    next 100 m up, and never less than 100 m.
  - The wind strip sits under them on the same distance axis.
  - Moving along it writes "31 km · 39 m · Tailwind" above the chart and puts a pin on the map with the
    distance and height. Moving along the line on the map does the same.
  - The hint and the reading share one line, so the chart never moves.
  - Ask for the heights when the detail opens, and hold the chart's place until they land. Save them
    beside the route lines in `client/geometry-cache.ts`, under the same `routeId@version`.
  - If there are none, show the wind on its own with the line on board 6j.
  - Credit Open-Meteo and Copernicus in the footer and in Preferences → About.
- **A route whose file has no heights** (`ascentM` is null):
  - Leave the climb out of its facts, everywhere. Its hills can still show, from PR 5.
  - With Climbing on No Preference, it's scored as usual.
  - With Flatter or Hillier, the API returns it in `unranked` with the verdict `missing_elevation`. The
    row says "Elevation unavailable" and the detail says why (board 6i).
- **Remove from shortlist** lives here. The panel has no remove control until then.

### PR 7: Preferences and Pause

- **Saving:** `PATCH /users/me` with `expectedVersion`, debounced. Then dim the panel and ask for new
  rankings. Don't send preferences with `POST /recommendations`: the API uses the saved profile.
- **Where each control saves:**

  | Control | Field |
  |---|---|
  | Seasonal Scoring | `preferences.temperature.seasonalTolerance`: `cooler-winters` or `none`. It covers sunshine too since API v0.52.0. |
  | Prefer Dry Roads | `preferences.preferDryRoads` |
  | Ideal Wind | `preferences.wind.preferTailwind`. Absent means Calm. |
  | Headwind, Crosswind | `preferences.wind.comfortableHeadwindKph`, `comfortableCrosswindKph` |
  | Never Colder Than | `minimumStandards.minimumTemperature`: fixed, or monthly with 12 values |
  | Never Hotter Than | `minimumStandards.maximumTemperatureC` |
  | Gust Limit | `minimumStandards.maximumGustKph` |
  | Chance of Rain | `minimumStandards.maximumPrecipitationProbability`, as a fraction |

- **Limits follow iOS:**
  - `null` is None. Never fill in a limit for a rider who hasn't set one.
  - The gust slider runs from 20 to 80, and 80 means None. Headwind and crosswind run from 5 to 40.
  - Below −10° for colder, and above 40° for hotter, means None.
  - Turning on Vary by Month starts every month at the current limit. Turning it off keeps this
    month's.
- **Recently Ridden:** the prototype says 28 days, the API's default. Keep a rider's own
  `lookbackDays` if they have one, and show that number.
- **Units:** `settings.display.unit` holds km or miles, and `settings.units` holds °C/°F and
  km/h/mph.
- **Pause:** `PUT` and `DELETE /users/me/pause`.
- The settings button beside the search arrives with this PR. Sign-out moves in here, so remove the
  `ponytail:` sign-out chip in `app/src/pages.tsx`.
- Passkeys (SPEC §11.2) can be their own PR.

### PR 8: the remaining states

**The forecast states** are boards 4a to 4h. The panel's banner depends on `minimumStandardsStatus`:

| Status | What it says |
|---|---|
| `none_meet` | "Each of these rides goes past one of your limits. Here are the best available options." |
| `unknown` | "We couldn't confirm a ride within your limits because some forecasts are unavailable." |
| `no_feasible_departure` | The "No ride fits your window" state |

- **No ride fits your window** offers other times from `POST /recommendations/next-windows`:
  - Label `best_next_days` "Best in the next 6 days". It covers tomorrow to today+6.
  - Highlight `recommendedKind`, even if another window scores higher.
  - The labels are in the extension's `windowName`, `windowWhen` and `windowBest`.
- **Two more banners** use the same component and aren't drawn:
  - `availabilityReason: provider_unavailable`: "{provider} has no forecast for these days.", with
    **Change forecast provider**. It replaces the `unknown` banner.
  - Every route outside the preferred distance: "None of your selected rides is within your preferred
    distance range. These are the best options at other distances."

**The first load** is boards 6a, 6b, 6e and 6f. It's for a browser with nothing saved. Everyone else
should see their last results straight away (SPEC §7.7), but the app only saves the route lines so far.
Save the last recommendations in this PR too, or every visit is a first load. "Couldn't refresh"
(board 4d) needs them as well.

1. While the routes load, the map rests on `gb` and the panel holds the places of the best pick and the
   rows. The shapes hold still. The pill on the map says "Loading your routes…".
2. When the library and the shortlist are in, the names, colours and lines are real, and the map flies
   to them. The rows are in the rider's own order. The pill says "Checking the forecast…".
3. When the scores land, the rows take the API's order.

- Mark the panel `aria-busy` until step 3, and hide the shapes from screen readers. The pill is the
  announcement.
- **If the routes don't load** and nothing is saved, show board 6c or 6g. It also replaces the plain 502
  page in `showMap`.
- **If only the forecast fails**, keep step 2's rows with "Couldn't check the forecast", which `view.ts`
  already says. Put board 4d's line above them without a time: "Forecast unavailable." and
  **Try Again**.

**Signed out** is boards 6d and 6h. It's the live sign-in card with one line changed: "You've been
signed out. Sign in to pick up where you left off."

- Show it when a session was refused, not on a first visit. There are two places, and both already send
  the rider to `/sign-in?next=…`: `api()` in `client/library.ts`, and `showMap` in `worker.tsx`. Add
  `expired=1` to both.
- The live buttons stay as they are, with their logos and `data-rmx-document`.
- `next` brings the rider back to the same route and day.

### PR 9: Download GPX

Built: see item 17. `GET /routes/:id/gpx` answers the owner with the file, and the detail's actions have
the row.

`/api/client-errors` is built too (SPEC §11.3). Still to come: Web Analytics, which Dan switches on in Cloudflare.

## Gotchas from the spike

- **`wrangler dev` rewrites `request.url` and `Host`** to the first route's host, app.ride-on.cc,
  unless `dev.host` is set.
  - That's why `wrangler.jsonc` sets `dev.host: localhost:8788`.
  - Without it, every local request looks signed out and the callback URL is wrong.
- **Workers static assets return a 307 for any path containing `@`.**
  - The build copies the 2x sprite as `sprite2x.*`.
  - `transformRequest` in `map.ts` points requests at it.
- **`cop()` rejects POSTs with `Sec-Fetch-Site: same-site`**, so other ride-on.cc subdomains can't
  post forms in. `SameSite=Lax` alone would let them.
- **Apple and Google sign-in can't finish locally.**
  - The API's config schema requires https for `baseUrl`, `trustedOrigins` and `clientRedirects`.
  - Adding an http callback breaks the local config: `/auth/me` then returns 503
    `LOGIN_NOT_CONFIGURED`.
  - Locally, `DEV_SESSION_TOKEN` signs you in on localhost instead. Get one with
    `bun run dev:session`.
- **Local scores use Apple Weather**, the default for new riders.
  - `api/.dev.vars` needs `APPLE_WEATHER_CONFIG_JSON`: the WeatherKit key `8DTB7B2CC6` with the
    `com.danbarclay.rideon.web` Services ID (see `docs/apple-weather.md`). Without it, every route
    comes back `unassessable` (`missing_weather`).
  - Keep the local rider on Apple Weather. The Met Office BPF key allows 55 calls a day, and local
    runs that use it can leave nothing for the live board.
  - To move a rider over from Met Office, change `settings.forecast` as well as the provider:
    `representation: "deterministic"` and `freshnessBasis: "retrieval-time"`. With Met Office's
    `model-run` left in place, every route comes back `missing_weather`.
  - A fresh local session also needs `POST /users` first, or `/users/me` returns 404.
- **Seed local routes** by posting GPX to `/api/routes` with `Content-Type: application/gpx+xml`.
  Twelve or more are needed to see the full-shortlist sheet.
- **`api/.dev.vars` doesn't hot-reload.** Restart the API's `wrangler dev` after editing it.
- **Start the API before the app.** Started together, both `wrangler dev`s go for inspector port 9229
  and one fails with "Address already in use". `--inspector-port 9239` on the app avoids it.
- **Remix fetches same-origin links and form posts.** A form that redirects off-site (sign-in) or
  must drop the page's memory (sign-out) needs `data-rmx-document`, or it fails with "Failed to
  fetch". See `remix/guides/05-interactivity.md`.
- **MapLibre is vendored**: it's imported at runtime from `/vendor/` and isn't bundled. pmtiles is
  bundled into `map.js`.
- **Remix 3 idioms:**
  - A component is `function C(handle) { return () => jsx }`.
  - JSX uses `class` and `charSet`.
  - Hydrated islands use `clientEntry`.
  - The best reference is the package's own guides, in `app/node_modules/remix/guides/`.

## Working rules

- **Branch names** can be at most 23 characters, including the prefix.
- **Every change gets a PR.** Never commit to `main`. In this repo, merge your own PR with
  `gh pr merge --merge`.
- **Ask Dan before anything outward-facing:**
  - production secrets
  - manual deploys (`bun run deploy`). Deploys through `web-deploy` on merge are agreed.
  - publishing to the maps.ride-on.cc bucket
- **Secrets** go in an ignored `.dev.vars` or in Worker secrets.
- **Never log** tokens, GPX bodies, forecast bodies or auth headers (`api/CLAUDE.md`).
- **Don't use the Modern Web Guidance skill** unless Dan asks for it.
- **The Claude Design rules** are in [`design/README.md`](design/README.md).
