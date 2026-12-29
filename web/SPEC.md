# app.ride-on.cc: web app spec

Status: spec, 24 October 2026, written from the design interview. It was updated on 24 December 2026 to
match the finished v1 design, and on 29 December to add planned rides (§7.9), deleting routes (§7.10) and a
shorter footer. `web/app` is live with v1. Those three aren't built yet.
[`HANDOFF.md`](HANDOFF.md) says what's built, what's next and how each screen maps onto the API.
[`design/`](design/README.md) is the design's source. Where a word or a layout differs from this
spec, the design wins. Where the design's numbers differ from the API, the API wins.

Read with: [`DESIGN-SYSTEM.md`](../DESIGN-SYSTEM.md) (the iOS system this borrows from),
[`docs/api.md`](../docs/api.md), [`docs/planning-api.md`](../docs/planning-api.md),
[`docs/authentication.md`](../docs/authentication.md), [`docs/maps/README.md`](../docs/maps/README.md),
[`docs/extension-design-handoff.md`](../docs/extension-design-handoff.md) and
[`extension/README.md`](../extension/README.md). The seed design system is in
[`design-system/`](design-system/README.md).

---

## 1. What it is

A signed-in web app where riders see their saved routes on Ride On's cycle map. The
shortlisted routes are coloured by how well they score on the selected day. It does what the
browser extension does, except importing routes.

- **Home is the whole library on the map**, not just the shortlist.
- **It's a companion to the extension.** The extension imports routes while you're on cycle.travel.
  The app is where you look at them. The app has no import UI, and its empty state points to
  the extensions (§7.6).
- **Audience is phased.** v1 serves existing extension users. Wider sign-ups come later with the
  landing page.
- **Desktop and mobile have equal parity.** Mobile follows the iOS Routes tab (§5.2).
- **Signed out**, `/` goes to `https://ride-on.cc`. An Astro landing page will be built there
  later as a separate project. Until it exists, `/` goes to `/sign-in`. A signed-out deep link
  goes to `/sign-in?next=<path>`.
- **Coverage is Great Britain only.** Only GB routes are supported for now. The map's `maxBounds`
  is the basemap bbox (−8.7, 49.8 → 1.9, 60.9) plus a small margin, and non-GB routes are out
  of scope.

## 2. Principles

These are DESIGN-SYSTEM.md §1, translated for the web.

1. **Ride On recommends routes; it doesn't navigate.** There's no Directions or turn-by-turn CTA.
   Actions send the route elsewhere: cycle.travel, a calendar, a GPX file.
2. **The map is the content. Glass is the functional layer.**
   - These are glass: the panel, the day strip, the map controls, popovers and the hover glance card.
   - These are solid: rows, cards and chips inside the panel.
   - Glass never sits on glass. A popover opened from the panel renders outside it, over the map.
3. **Don't copy the extension's look.** The extension is themed to feel native on cycle.travel.
   The *map* copies cycle.travel (decided in docs/maps). The *UI* takes after the iOS app.
4. **Minimal by construction.** The chrome is one floating panel, one day strip and the
   appearance toggle. Anything else has to earn its place.
5. **One tinted action per screen at most**, as on iOS.
6. **Meaning is triple-encoded:** colour + symbol or number + words. A score is never just a
   colour.
7. **The client never re-sorts or reinterprets scores.** It shows the API's order and verdicts, as
   in the extension handoff.

## 3. Phases

The design covers everything, with each screen labelled by phase. The build ships v1 first.

| Phase | Scope |
|---|---|
| **v1** | Sign-in (Apple, Google, passkey). Library on the map. Shortlist add, remove and swap. Planned rides. Deleting routes. Route identity colours on the map. Day strip. Hover glance card. Progressive route detail. Actions (Open in cycle.travel, Add to Calendar, Download GPX, shortlist). Preferences. **Pause**. Empty, loading and error states. Next good windows. Dark UI. Deep links. |
| **v2** | Track a ride and its alerts: bell, fixed departure pill, alerts popover, Move alerts, Undo. Web push. |
| **Later** | Check-in and History. A keyboard shortcut layer, scoped separately (§10). Wider audience and the landing page. The dark map shipping (§6.6). Non-GB routes: v1 is UK only, as Dan confirmed on 24 December 2026. |

## 4. URLs

Deep links are private. Every URL needs a session, and nothing is publicly shareable.

| URL | Shows |
|---|---|
| `/` | Map and panel home. The selected day is the best day. |
| `/?day=2026-10-27` | Home on a chosen day. |
| `/routes/:routeId` | That route selected, with its detail in the panel. `?day=` is the day it's showing, which can differ from the list's (§7.9). |
| `/library` | Edit Library, for deleting routes (§7.10). |
| `/preferences` and `/preferences/:section` | The preferences push inside the panel (§7.4). |
| `/sign-in` | Apple, Google and passkey buttons (§11.2). |
| `/auth/callback` | The browser handoff's redirect (§11.2). Never shown. |

- **Selection uses `pushState`**, so Back closes the detail.
- **The camera lives in the URL hash** (`#zoom/lat/lon`) via `replaceState`, so it never fills
  history.
- **Bare URLs:** a deep link with no hash fits the selected route, or the library.

## 5. Layout

### 5.1 Desktop and tablet (viewport ≥ 768px wide)

```
┌────────────────────────────────────────────────────────────────────────┐
│ ┌──────────────┐                                                   [◐] │
│ │ Panel (glass)│                                                       │
│ │ 380px        │              map (full-bleed)                         │
│ │ search  ⚙    │                                                       │
│ │ best pick    │         ╭─ glance card on hover ─╮                    │
│ │ shortlist    │                                                       │
│ │ library      │                                                       │
│ │              │       ┌─ day strip (glass) ─────────────┐             │
│ │ updated ·    │       │ Sat Sun Mon Tue Wed Thu Fri     │             │
│ └──────────────┘ © OSM └─────────────────────────────────┘             │
└────────────────────────────────────────────────────────────────────────┘
```

- **Panel:** a 380px column (the iOS iPad and Mac width), inset 12px from the top, left and
  bottom. It has a 34px radius and regular glass. The header is pinned and the content scrolls
  beneath it, fading into the bottom edge.
- **Day strip:** a glass capsule centred on the *visible* map (to the right of the panel), 16px
  above the bottom.
- **Top right:** the appearance toggle. Nothing else.
- **"© OpenStreetMap"** sits bottom-left of the visible map, 12px right of the panel. It fades
  after 5 seconds or the first move, as on iOS.

### 5.2 Mobile (< 768px): iOS Routes parity

- The map is full-screen. The panel is a bottom sheet with iOS's two detents: **medium at 56%**
  and **large up to the safe-area top**. It never fully hides.
  - Drags track 1:1 and settle on the detent their momentum projects to (`--motion-panel-detent`).
  - Tapping the grabber toggles between the detents.
  - Pulling the content down at the large detent drops the sheet to medium.
- The day strip rides just above the sheet's top edge at medium and hides at large.
- There's no hover, so tapping a line selects it straight away. The tap tolerance is 22px, as on iOS.
- The appearance toggle sits top right, below the safe area.

### 5.3 The MapShell scaffold

Every screen is the same shell with different slot contents. The map never unmounts.

- `MapShell` owns one MapLibre map and four slots: `panel`, `dayStrip`, `controls` (top right)
  and `overlay` (glance card, popovers, toasts).
- A `ResizeObserver` measures the slots and calls `map.setPadding()`. As a result, `fitBounds`,
  `easeTo` and the centre all use the visible area, not the area under the glass.
- Mobile uses the sheet's current detent height as the bottom padding.
- Each route (`/`, `/routes/:id`, `/preferences`) only swaps the slot contents, and the camera
  animates with them.

## 6. The map

### 6.1 Source

- The map is MapLibre GL JS, using the same major version as the `docs/maps` prototype (6.x).
- The style, sprite and Montserrat glyphs come from **maps.ride-on.cc**. `maps/style`'s `web`
  target publishes versioned paths (§12.3).
- The prototype and the app load the same URLs.

### 6.2 Route layers

All the library's routes go in one GeoJSON source. Three line layers, plus the selection's
markers, sit **below the map's label layers**:

1. **`routes-hit`:** invisible, 22px wide. It handles hover and click, so thin lines are easy to hit.
2. **`routes-casing`:** a white casing under the coloured line.
3. **`routes-line`:** colour and width by state. Changing state uses `setFeatureState`, never a
   data rewrite.

| State | Line |
|---|---|
| In the library, not shortlisted | Thin (2px) neutral grey, no casing |
| Shortlisted | Its identity colour (§6.3), 4px, white casing, whatever it scores |
| Hovered | +2px, drawn above the others |
| Selected | Keeps its identity colour, 6px. Everything else fades to 35% opacity. Start and Finish markers (Finish only when the ride doesn't end where it started). Direction chevrons along the line from z12. |
| Paused (§7.5) | Every line is neutral, as in the library |
| Edit Library (§7.10) | Every line is neutral, and the ticked routes are `#d70015` |
| Checking the forecast | Lines keep their colours. The panel dims until the new scores land (§7.7) |

### 6.3 Route identity colours and score words

Dan replaced the score bands with one colour per route. `HANDOFF.md` has the full decision.

- **Twelve colours:** each shortlisted route holds one of `--route-1` to `--route-12` for as long as
  it's shortlisted. The line under its score matches its line on the map.
- **Contrast:** the colours are drawn on the undimmed map with a white casing.
- **Scores keep their words:**

| Score | Words |
|---|---|
| ≥ 75 | "Great · 82" |
| 60–74 | "Good · 68" |
| 50–59 | "Fair · 54" |
| < 50 | "Not recommended · 41" |

- **Satin gold:** a score that rounds to 90 or more is gold, on the number only, in every list. The
  route's colour line under it doesn't change. The light drifts on two numbers only, the best pick's
  and the detail ring's, and it holds still under `prefers-reduced-motion: reduce`.
- **Verdicts outrank words:** "Below your minimums" and "Doesn't fit your window" come from the
  API (`best.standards`, `unranked`). They show beside the score.

### 6.4 Focus dimming (dropped)

The bands needed a veil over the basemap. Identity colours don't, and Dan asked for the
reduced-opacity map to go.

### 6.5 Map key (dropped)

With no bands there's nothing to key: the panel is the key.

### 6.6 Dark mode

- **The UI follows the system**, with light and dark tokens in the design system.
- **The dark map is for Claude Design to explore** (§13): land, water, roads, the network colours
  and labels, plus a check of the route colours over it. A dark style that works answers open
  decision 6 in `docs/maps/README.md`.
- **Until a dark style ships**, the map stays light in Dark Mode. The controls over it are held
  light too, as on iOS (DESIGN-SYSTEM.md §2).

### 6.7 Hover glance card (desktop only)

Hovering `routes-hit` opens a small glass card anchored near the cursor.

- **Timing and placement:** 120ms in, a 100ms grace on leave. It sits 16px from the cursor and
  flips at the viewport edges.
- **A scored route shows:**
  - name
  - score and its word
  - day, departure → ~finish
  - up to three condition chips (temperature range, wind, rain)
  - any verdict ("Below your minimums")
  - for a planned ride, "Planned" and its own day (§7.9)
- **An unscored route shows:** its name, ↔ distance, climb and "Add to shortlist to score it".
- **Overlapping lines:** when several lines are under the cursor, it lists up to three, best score
  first.
- **Click selects.** The card is never the only way to get its information: the panel row says
  the same.

### 6.8 Selected route

- **The camera** fits the route inside the padded visible area (§5.3).
- **Profile ↔ map scrub:** hovering or dragging along the detail's profile moves a pin along
  the route on the map, labelled with the distance and height. Hovering the selected line moves the
  profile's cursor.
- **Wind view:** a "Show wind on the map" toggle in the detail's Wind section (default off). While
  it's on, the selected line is drawn by wind effect from `best.windStretches`:
  - tailwind in the accent, crosswind orange, headwind red, light wind grey
  - a worded legend beside the toggle
  - where the road is ridden twice, the return is offset, as in iOS's `WindRouteMap`
  - turning it off restores the route's colour

## 7. The panel

### 7.1 Home: best pick card + list

From the top:

1. **Header (pinned):**
   - a "Search routes" field, which filters the library and shortlist by name on the client
   - a preferences button (⚙)
2. **Best pick card (solid):**
   - "Best pick · Sat" pill, route name and score. The pill says "Best available" when the API's
     `recommendation.kind` is `best_available`
   - departure → ~finish, ↔ distance and climb
   - up to 4 condition chips
   - verdict line ("✓ Meets your preferences" or "⚠ Below your minimums")
   - clicking it selects the route
   - on a planned ride's day, that ride is the card instead (§7.9)
   - **Planned**, under the card: rides planned for other days (§7.9)
3. **Shortlist, "4 of 12":** rows in the API's ranking order. Each row has:
   - score over the route's colour line, name, departure → ~finish, distance
   - one line of conditions, and the verdict where there is one
   - the ▲/▼ change badge from `best.scoreChange`
4. **Doesn't fit your window:** the API's `unranked` routes, with the reason in words.
5. **Library:** every other route, newest first, as the API orders it. Each row has the name,
   "42 km · 180 m · 46% unpaved" (surface from `/routes/:id/surface`) and the source. Hovering or
   selecting a row shows **Add to shortlist**. **Edit** in its header opens Edit Library (§7.10).
6. **Footer:** "Updated 08:12", and nothing else.
   - The Met Office credit and the time the forecast was retrieved are in Preferences (§7.4).
   - Any other provider's line stays, as Apple needs its mark beside its data.

Rows and the map stay in sync:
- Hovering a row highlights its line on the map.
- Hovering a line highlights its row.
- Selecting either does both.

### 7.2 Route detail (progressive, iOS split)

Selecting a route pushes its detail into the panel. The first screen is a compact summary, and
more sections follow as you scroll, mirroring iOS Ride detail (DESIGN-SYSTEM.md §9).

1. **Verdict card:**
   - score ring
   - score word and verdict
   - change since the last update
   - last ridden
   - one or two notes (`message`, `best.drawbacks`)
2. **When to Ride:** this ride's own seven days, then the best departure on the chosen day plus up to
   three alternatives (the API's tested alternatives), its riding window, and its plan (§7.9). Choosing
   any of them updates everything below.
3. **Along the route:** the hills on a km axis, drawn as the iPhone app's `RouteProfile` draws them,
   scrubbable and synced with the map (§6.8):
   - the elevation (`GET /routes/:id/elevation`, §12.5), with its highest point marked
   - the wind strip (`windStretches`)
   - the scrubbed point in words above it: distance, height and wind
4. **Forecast on the ride:** an hourly grid of time, sky, temperature, wind, gusts and rain
   chance (`best.rideHours`).
5. **Temperature on the ride** (`temperatureAlongRide`): air and feels-like lines, the coldest and
   warmest points, the rider's ideal range and the usual range for the time of year.
6. **Rain on the ride**, or **Rain and roads** when `preferDryRoads` is on:
   - each hour's chance and amount, with wet hours tinted. A dry ride says so in one line instead.
   - where surface water is likely along the route (`best.roadConditions`). Unknown stretches stay
     blank, never dry.
7. **Sky on the ride:** the sky share bar (`skyConditionShares`).
8. **Wind on the ride:**
   - "Wind from the south-west" beside a wind compass
   - the wind share bar
   - gusts
   - the "Show wind on the map" toggle (§6.8)
9. **Why it scored N:** `best.factors`, sorted high to low, each with a bar and one plain sentence.
   A null factor isn't shown, and penalty points never are.
10. **Actions** (plain accent buttons, none of them tinted):
    - **Open in cycle.travel.** Only for routes with `source.providerId === "cycle-travel"`. It
      opens the journey page built from `source.externalId`; `extension/lib/cycletravel.ts` knows
      the paths.
    - **Add to Calendar.** A small menu with **Google Calendar** (a template link) and
      **Apple / Outlook (.ics)**, an `.ics` file generated on the client. Both carry the route
      name, departure → estimated finish, the score in the notes and a link back to
      `/routes/:id?day=`.
    - **Download GPX**, if the route has a stored line (§12.5).
    - **Add to shortlist** or **Remove from shortlist**.
    - **Delete Route**, in red (§7.10).
11. The footer, as on home. Other credits sit beside what they're for: Apple Weather's mark and legal link
    in the road block, and Open-Meteo and Copernicus under Along the Route.

Unscored routes show only the header, the facts, the surface and **Add to shortlist**, which
scores the route straight away (§7.3).

### 7.3 Shortlist

- **Add** sends `PUT /route-selection` with the new list and `version`, then scores at once:
  - the line and row go to "Checking the forecast…"
  - then the score arrives
- **The cap is 12.** Adding a 13th opens the **swap popover**, a glass popover over the map:
  - it lists the 12 with their scores, the lowest-scoring one pre-selected
  - **Swap** is the one tinted action; **Cancel** backs out
  - it's one decision and is never silent
- **On `409 SELECTION_VERSION_CONFLICT`:** refetch, re-apply the rider's change if it still makes
  sense, and otherwise re-show the popover with the fresh list. Never retry blindly.
- **Remove** is immediate, with an Undo toast in the overlay slot.
- **A ride that leaves the shortlist loses its plan.** Undo puts both back. The swap popover doesn't
  suggest a planned ride unless every ride is planned.

### 7.4 Preferences (panel push)

The panel pushes to Preferences with a back chevron. The map stays put. **Every change saves
straight away** (`PATCH /users/me` with `expectedVersion`, debounced). There's no "try without
saving" mode. The panel dims while the new scores load, then the rides re-rank.

The sections, in order, map the extension's Prefs and When tabs onto the iOS screens:

- **What makes a good ride:**
  - **Ideal Temperature** (its own page): a range on the temperature ramp, **Seasonal Scoring** for
    cooler and cloudier times of year, and the limits. Never Colder Than can **Vary by Month**.
  - **Comfortable Wind** (its own page): ideal wind (Calm or Tailwind), then the wind envelope with
    headwind, crosswind and gust limit sliders. Crosswind sensitivity was left out.
  - Sunshine, rain, **Prefer Dry Roads**, climbing and recently ridden.
- **Distance:** the extension's `DistanceCard`. "No limit" is a real choice.
- **When:** "Daylight hours" or "Choose times" (Leave After and Back By).
- **Deal-breakers:** Never Colder Than, Never Hotter Than, gust limit and chance of rain. Each can
  be None. A ride past any of them is "Below your minimums", whatever it scores.
- **Riding:** average speed and departure interval.
- **Weather:** the forecast provider, and when the forecast was retrieved.
- **Units** (§12.5).
- **Pause Ride On (v1):** the extension's choices, today + 3, today + 7 or "Until I turn it back
  on" (`PUT /users/me/pause`).
- **Account:**
  - sign-in methods
  - **passkeys:** list, add, rename, remove (§11.2)
  - sign out
- **About:** the map credits, as in iOS Preferences → Maps (OpenStreetMap, Protomaps, terrain
  sources, each linking to its terms), weather attribution ("Powered by Met Office data" is here, not in
  the footer) and the version.

On a `409` version conflict, refetch the profile and re-apply the edited field.

### 7.5 Paused: quiet map

While `user.pause` is set:

- **Lines go neutral**, as unscored.
- **The day strip hides.**
- **No forecast calls are made.**
- **The panel's top shows a card:** "Ride On is paused until Mon 3 Nov" (or "until you turn it
  back on"), with **Resume** (`DELETE /users/me/pause`) as the one tinted action.
- **The library stays browsable:** names, distances and the map all work.
- **Resuming** fetches fresh recommendations (the extension's behaviour).
- **`resumesAt`:** the client compares against it. It never calculates the time itself.

### 7.6 Empty state (no routes)

- The map rests on a GB overview.
- The panel shows one solid card:
  - **Import routes from cycle.travel**
  - one line of how-to: "Install the extension, open a journey on cycle.travel and save it"
  - **Add to Chrome** and **Add to Safari**
- Preferences stay reachable from the header.

### 7.7 Loading: stale-while-revalidate

This mirrors iOS's cached ride board (#287, `docs/app-loading.md`).

- **Paint saved content first.** The last recommendation response for this user, day and profile
  version is kept in IndexedDB. It paints at once, labelled "Updated 2h ago".
- **Refresh in the background**, then crossfade the scores and re-rank the rows
  (`--motion-materialize`, `--motion-snappy`).
- **Honour `weather.refreshAt`.** Don't re-ask before it unless the profile, the shortlist or the
  day changed.
- **Day change:**
  - the panel dims and the lines keep their colours
  - a glass "Checking the forecast…" pill shows in the overlay slot
  - when the scores land, the rows re-rank together
- **Library geometry** is cached per `routeId@version`, which never changes for a version
  (§12.4).

### 7.8 Other states the design covers

`States.dc.html` draws the first four, on desktop and mobile:

- **Forecast incomplete:** `minimumStandardsStatus: unknown`. The best pick becomes "Best available".
- **Every ride goes past a limit:** `minimumStandardsStatus: none_meet`.
- **No ride fits your window:** every route is `no_feasible_departure`. The panel offers the
  windows that would work, from `POST /recommendations/next-windows`.
- **Couldn't refresh** (API unreachable or offline): keep the cached content, with a quiet footnote.

The rest are drawn too, as boards 6a to 6j:

- **First load**, before there's anything cached: placeholders in the shape of what's coming, then the
  routes, then the scores. If the routes don't load, one card says so, with **Try Again**.
- **Session expired:** go to `/sign-in?next=`. The card says the rider has been signed out.
- **Elevation unavailable:**
  - With a climbing preference, the route has no score, and the detail says why.
  - Without one, it's scored as usual, and the climb is left out.
  - If the hills themselves can't be fetched, the profile shows the wind only.

### 7.9 Planning a ride

A rider can plan a shortlisted ride for one of the next seven days. From then on, that day's weather is
what the ride shows, whatever day the list is on. `Plans.dc.html` boards 7a to 7k draw it.

- **When to Ride** in the detail (§7.2) is where it happens:
  - The seven days have this ride's own scores, inside its own window. Choosing one doesn't move the list.
  - The window is the rider's usual one, any daylight, or the ride's own Leave After and Back By.
  - **Plan for Sun 25 Oct** saves the day and the window. Once it's planned: "Planned for Sun 25 Oct", with
    Remove, and Move Plan or Update Plan when something else is on show.
- **It opens on the plan's day**, or the list's day if there's no plan.
- **On home:**
  - On its day, the planned ride is the top card, with "Planned · Sun 25 Oct".
  - On other days, it's under Planned, with its date.
  - It leaves the shortlist's ranking, and a dot in its colour marks its day on the strip.
- **A plan has no start time and no alerts.** Tracking (v2) has both.
- **It goes** once the day has passed, or when the ride leaves the shortlist. Pausing only hides it.

### 7.10 Deleting routes

Boards 8a to 8e draw it. Deleting is for good and on every device, so it always asks first and has no Undo.

- **One route:** Delete Route, the last action in its detail.
- **Several:** Edit in the Library header lists every route, A to Z, with a tick for each. Clicking a line on
  the map ticks its route too. One red button says "Delete 2 Routes".
- **The question** says what goes with it, such as a plan, and that a cycle.travel route can be added again.

## 8. Day strip

- **Next 7 days:** today + 6, from `days[]` in the response (`previewDays: 7`, see planning-api.md
  "Day tiles").
- **Bars:** each day is a neutral bar whose height is that day's best score, with the day name and
  the number. The selected day's bar uses the label colour, and the number is gold from 90.
- **Days that can't be ridden:**
  - rain-out days show a symbol and a stub
  - days with `availability: none` or no feasible ride are shown but can't be selected
- **It hides** while a ride is open, as the ride has its own days (§7.9), and in Edit Library.
- **Planned rides** put a dot in the route's colour over their day.
- **The best day is pre-selected:** the highest best score, with the earliest winning a tie.
  Choosing a day updates `?day=`, the panel and the map.
- **Accessibility:** it's a row of buttons with the selected state (`aria-pressed`) and a visually
  hidden summary sentence. On iOS, `DayStrip` is the model.

## 9. Liquid Glass on the web

The rider chose **maximum fidelity**, with **no hard performance floor**: ship it and react to
real reports.

- **Frosted base everywhere:**
  - `backdrop-filter: blur() saturate()` over a translucent tint
  - a rim highlight as inset shadows
  - a soft outer shadow
  - recipe tokens in `design-system/tokens.css`
- **Refraction on top where supported:** an SVG `feDisplacementMap` lens via
  `backdrop-filter: url(#glass)`. Only Chromium supports it, so Safari and Firefox keep the frosted
  base. Detect support with `CSS.supports`, never the user agent.
- **Regular glass only.** The cycle map is light, so iOS's rule applies: controls over it use
  regular glass, held light in Dark Mode while the map stays light.
- **Fallbacks are not optional:**
  - `prefers-reduced-transparency: reduce` → opaque surfaces
  - `prefers-contrast: more` → solid with a visible border
  - `forced-colors: active` → system colours, no backdrop
- **Glass never sits on glass.** Glass that touches or morphs (the day strip and the
  checking-forecast pill) shares one layer, rather than glass being stacked.

## 10. Accessibility

- **The list is the accessible path.** Everything on the map (select, hover facts, scores, wind)
  is reachable from the panel. The canvas is labelled, and its lines aren't focusable.
- **Contrast:** 4.5:1 for text, 3:1 for large text and graphics, including the route lines (§6.3).
- **Triple encoding everywhere**, with the extension handoff's wording.
- **Hit areas:** 44px touch targets and the 22px line hit area.
- **`prefers-reduced-motion`:** the camera jumps instead of flying, re-ranks crossfade, and the
  detents settle with `--motion-smooth`.
- **Text resizing:** respects the browser font size. Type sizes are in `rem`.
- **Out of scope here:** keyboard shortcuts beyond the platform's (Tab, Enter, Esc and focus
  rings) are their own later piece of work.

## 11. Architecture

### 11.1 Stack

- **App:** `web/app/` is **Remix 3** (`remix` 3.1.x) on **Cloudflare Workers**, as the Worker
  `ride-on-app` on `app.ride-on.cc`.
- **Remix 3's component model:** setup runs once and returns a render function, state is plain
  variables plus `handle.update()`, and there are no hooks.
  - The panel and the day strip are server-rendered JSX.
  - `MapShell`'s map is a hydrated client entry.
  - `<Frame>` handles partial updates where useful.
- **On Workers** (proved by the spike): `remix/router` answers the Worker's `fetch`, and
  `src/worker.tsx` server-renders with `remix/middleware/render`. `cop()` rejects cross-site
  posts, including from other ride-on.cc subdomains, which `SameSite=Lax` would let through.
- **The client:** `build.ts` bundles the client entries with `Bun.build` into `public/`, and
  Workers static assets serve them (no `remix/assets`). MapLibre is vendored there as its ESM
  build and imported at runtime, so the hydrated entry stays small and the map loads after it.
- **Tooling:** Bun, Biome and TypeScript, as in `extension/` and `api/`.

### 11.2 Auth: same-origin BFF

`api.ride-on.cc`'s cookies are host-only, so the app Worker acts as a backend-for-frontend:

- **The proxy:** `app.ride-on.cc/api/*` forwards to `ride-on-api` over a **service binding**
  (`API`), so there's no public hop. The browser only ever talks to its own origin.
- **The session** is a Better Auth session. Its token lives in `__Host-ro_session`
  (`HttpOnly; Secure; SameSite=Lax; Path=/`, 7 days).
  - The BFF forwards it as `Authorization: Bearer`.
  - It stores any `set-auth-token` refresh the API returns.
  - The token never reaches JavaScript.
- **Apple and Google** use the existing **browser handoff** (docs/authentication.md), run
  server-side:
  - `/sign-in` posts to the BFF, which runs `/auth/browser/start` with
    `redirectUri: https://app.ride-on.cc/auth/callback`.
  - The PKCE verifier and `state` are kept in a 10-minute `__Host-ro_handoff` cookie.
  - `/auth/callback` checks `state`, runs `/auth/browser/exchange` and sets `__Host-ro_session`.
- **Passkeys:**
  - `/sign-in` runs WebAuthn with `@better-auth/passkey/client` pointed at the BFF's
    `/api/auth/passkey/*`.
  - The BFF passes the challenge cookie and the browser's `Origin` through.
  - On `verify-authentication`, it turns the `set-auth-token` (the API's `bearer()` plugin is on)
    into `__Host-ro_session`.
  - This page is the "Ride On login page … for web passkey prompts" that authentication.md
    says is missing.
- **Sign out:** the BFF calls the API's sign-out with the bearer, then clears the cookie.
- **API configuration** (in `AUTH_CONFIG_JSON`; no code change expected):
  - add `https://app.ride-on.cc` to `trustedOrigins` (the passkey origin list is
    `baseUrl + trustedOrigins`)
  - add `https://app.ride-on.cc/auth/callback` to `clientRedirects`

### 11.3 Observability (Cloudflare-native only)

- **App Worker:** `observability.enabled: true` (Workers Logs and traces), as the API has.
- **Cloudflare Web Analytics:** the cookieless beacon.
- **`POST /api/client-errors`:** a small BFF endpoint for uncaught errors and unhandled
  rejections.
  - It records the message, stack, path, release and UA, and logs them to Workers Logs.
  - It sends no route names, coordinates or tokens, and is rate-limited per session.
  - The Worker takes out long decimals, quoted text (a parse error quotes the response) and
    any URL's query or hash before it logs.
  - A session, or an address when signed out, may log ten a minute. A page sends each error
    once, and five at most.
- **No third-party services.**

## 12. Data

### 12.1 Endpoint map

| Feature | Endpoint |
|---|---|
| Library | `GET /routes` (all pages, `limit=100`) |
| Line geometry | `GET /routes/:id/geometry` (polyline6), batched by the BFF (§12.4) |
| Surface | `GET /routes/:id/surface` |
| Shortlist | `GET` / `PUT /route-selection` (max 12, `version`, 409) |
| Day strip and the selected day's ranking | One `POST /recommendations` over the shortlist, with `days: {kind: "range", start: day, end: day}` and `previewDays: 7`. A multi-day response ranks each route once, on its best day, so it can't stand in for one day's ranking. |
| A ride's own week, and planned rides | `POST /recommendations` for that ride, or for the rides planned for the same day and window, with `riding.window` and `displayOnly: true` (§12.5) |
| Plans | `GET /route-plans`, `PUT` / `DELETE /route-plans/:id` (§12.5) |
| Delete a route | `DELETE /routes/:id` (§12.5) |
| Next good windows | `POST /recommendations/next-windows` |
| Profile, preferences | `GET` / `PATCH /users/me` |
| Pause | `PUT` / `DELETE /users/me/pause` |
| Weather attribution, provider | `GET /weather-providers` |
| v2: tracking, alerts, push | `/tracked-rides`, `/push-devices` |

`POST /recommendations` only scores the `routeIds` it's given, which is why only shortlisted
routes have scores.

### 12.2 Shared package: `packages/core` (`@ride-on/core`)

- **Workspace:** a root Bun workspace covers `extension`, `web/app` and `packages/*`.
- **Contents:**
  - score words and thresholds (90 for gold, then 75 / 60 / 50)
  - en-GB date, time, distance and unit formatting
  - the wind, temperature, rain and road derivations that were in the extension
  - API types
  - a fetch-based API client with the base URL and auth injected
- **Pure TypeScript.** No DOM and no Preact.
- **Migration:** the extension moves onto it in its own PR (Chrome and Safari both checked). The
  extension keeps its own colours.

### 12.3 Map style assets on maps.ride-on.cc

`maps/style`'s `web` target builds and uploads to the `ride-on-maps` bucket. CORS is already `*`.

- `style/v1/light.json`, plus `style/v1/dark.json` once designed. These are short-cached and
  point at the archives.
- `sprite/v1/…` and `glyphs/v1/{fontstack}/{range}.pbf`. These are immutable and long-cached.
- The Claude Design prototype, the app and any future landing page all load these URLs.

### 12.4 Library geometry

There's one geometry request per route, so a big library means many requests.

- **The BFF** serves `GET /api/library-geometry`. It fans out over the service binding with
  limited concurrency and returns one GeoJSON `FeatureCollection` keyed by `routeId@version`.
- **The client** caches features in IndexedDB by that key. A route's geometry never changes for
  a version.
- **Upgrade path:** if it's ever slow, an API-side `GET /routes?include=geometry` replaces it.

### 12.5 API gaps (needed before the matching UI ships)

The first two are on iPhone already. The app does them on the phone, so the API never needed to. The last
three are being built by the API's own agent, and `HANDOFF.md` has the contract.

- **Elevation for the profile** (done): `GET /routes/:id/elevation` returns 100 heights,
  evenly spaced along the stored line.
  - They come from Open-Meteo, as they do in the iPhone app, and are cached for good.
  - They're for drawing only. `ascentM` still comes from the imported file.
  - Open-Meteo and Copernicus are credited in the detail's footer and in About.
- **Download GPX** (done): `GET /routes/:id/gpx`, for the owner.
  - It's the file `get_route_file` gives agents: the stored line, without heights.
  - The iPhone app's version is "Send to a Bike Computer".
- **Temperature and wind units** (done): the API has gained `settings.units`, so the web saves °C/°F
  and km/h/mph there. Until a rider picks one, it goes by the browser's region.
- **Deleting a route:** `DELETE /routes/:id`. The iPhone app's Delete Route button is waiting for it too.
- **Planned rides:** `/route-plans` keeps a day and a window for each shortlisted route.
- **Answers for show:** `displayOnly` on `POST /recommendations`, so a ride tracked on the phone doesn't fix
  what the web shows, and the web doesn't use up the phone's tracking references.

## 13. Claude Design brief

- **Where:** the Claude artifact
  [Ride On Web: app.ride-on.cc](https://claude.ai/artifact/Hbnu1Gv2sGsiuYxUUsZbci). It moved there
  when standalone Claude Design closed on 14 December 2026. [`design/`](design/README.md) is the
  repo's copy.
- **Never** use the AnyVan design system.
- **Design system flow (design-first):**
  1. Claude Design builds the "Ride On Web" design system, starting from:
     - the seed in [`design-system/`](design-system/README.md)
     - `DESIGN-SYSTEM.md`
     - this spec
  2. Once the look settles, it's exported into `web/design-system/`, replacing the seed.
  3. From then on, the repo copy wins.
- **Deliverables:**
  1. **An interactive prototype on live MapLibre**, using the real tiles and style from
     maps.ride-on.cc.
     - **Fixtures:** about 10 real GB routes in fixture JSON shaped exactly like the
       `docs/api.md` responses, so components port straight to the app. The default camera is
       Richmond and Kingston (51.4455, −0.2665).
     - **Viewports:** desktop 1440 × 900 and mobile 393 × 852.
     - **Theme:** a light/dark toggle.
     - **Happy path:**
       1. Land on the best day, with the best pick card shown.
       2. Hover a line to see the glance card.
       3. Click to see the detail.
       4. Scrub the profile against the map.
       5. Turn on the wind view.
       6. Change the day ("Checking the forecast…").
       7. Add a 13th route and see the swap popover.
       8. Push into Preferences and watch a temperature change re-rank your rides.
       9. Pause, then Resume.
  2. **A static state board**, every frame labelled **v1**, **v2** or **later**:
     - stale-while-revalidate and checking forecast
     - paused (quiet map)
     - empty library
     - shortlist full
     - forecast incomplete
     - below your minimums and no match
     - doesn't fit your window
     - next good windows
     - elevation unavailable
     - sign-in (Apple, Google, passkey)
     - session expired
     - couldn't refresh
     - Reduce Transparency and Increase Contrast
     - v2 tracking: bell, fixed departure pill, alerts popover, Move alerts, Undo, web push
       permission
     - later: check-in and History
  3. **A dark cycle map exploration** (§6.6), with the route colours checked over it.

## 14. Build order

1. **This PR:** the spec and the design-system seed.
2. **Claude Design:** the design system, the prototype and the state board. Then export to
   `web/design-system/`.
3. **`maps/style` web publishing** to maps.ride-on.cc (§12.3).
4. **`packages/core`** (done) with the root workspace, and the extension migrated onto it.
5. **The `web/app` spike** (done): Remix 3 on Workers, the service binding, the BFF auth and
   an empty `MapShell`.
6. **v1 screens**, in this order:
   1. the library on the map (done)
   2. the shortlist and scores (done)
   3. the day strip (done)
   4. the detail (done)
   5. Preferences and Pause (done, without passkeys)
   6. the remaining states (done, with Chrome only in the empty library)
7. **The API gaps** (§12.5), when the matching UI is next.
8. **Planned rides, deleting and the shorter footer**: PRs 10 to 14 in `HANDOFF.md`.
