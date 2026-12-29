# Ride On Web: the Claude Design source

This folder is a copy of the Claude artifact
[Ride On Web: app.ride-on.cc](https://claude.ai/artifact/Hbnu1Gv2sGsiuYxUUsZbci). The project is
private. The copy was taken on 29 December 2026 and matches the project's own pages, styles and
scripts byte for byte.

The project moved there when standalone Claude Design closed on 14 December 2026.

## What's here

### `up/`: the project's files, as uploaded

- **`Prototype.dc.html`:** the interactive prototype (SPEC §13, deliverable 1). It runs on live
  MapLibre, and its guide steps through thirteen moments. The guide's State menu shows the other states.
- **`Screens.dc.html`:** the static boards 1a to 3j, on desktop and mobile:
  - home
  - detail, with each kind of rain and road panel
  - Preferences, Ideal Temperature and Comfortable Wind
  - the swap popover
  - paused
  - empty
- **`States.dc.html`:**
  - the four forecast states (4a to 4h)
  - more mobile screens (5a to 5d)
  - the first load, signed out, and a route with no elevation (6a to 6j)

- **`Plans.dc.html`:**
  - planning a ride for a day (7a to 7k)
  - deleting routes (8a to 8e)

  All three sets of boards are copied out of the prototype, so they can't drift from it.
- **`ride-on.css`:** the screen styles and tokens:
  - light and dark
  - `--route-1` to `--route-12`
  - Satin gold, rain and surface water
  - the glass recipe and its fallbacks
- **`proto.css`:** what the prototype adds on top: views, motion and neutral day bars.
- **`glass.js`:** Liquid Glass refraction (SPEC §9).
  - It only runs in Chromium.
  - `RideOnGlass.refractAll()` applies it to every `.glass` element.
  - `RideOnGlass.watch()` also follows elements added later and refits a lens when its element
    resizes.
- **`map/cyclemap.js`:** the map loader and the static boards' maps.
  - It loads MapLibre and the cycle map.
  - The style is SharedUI's, pinned to a repo commit on jsDelivr. The tiles come from
    maps.ride-on.cc.
- **`map/live.js`:** the prototype's one live map.
  - One GeoJSON source holds every route.
  - It has three layers: hit, casing and line.
  - All route state goes through `setFeatureState`.
- **`map/routes.js`:** the 15 fixture routes, in polyline6.
- **`map/elev.js`:** the elevation profiles for those routes.
- **`icon.png`:** the app icon, copied from `extension/public/icon/128.png`.

### `gen/`: the scripts that write `up/`

- **`parts.py`** holds the shared markup and sample data.
- **`proto.py`** writes `Prototype.dc.html` from `parts.py` and `proto-logic.js`.
- **`boards.py`** opens the prototype in Chrome, puts it in each state, and writes `Screens.dc.html`,
  `States.dc.html` and `Plans.dc.html`.
- **`proto-logic.js`** holds the prototype's state and handlers, in readable form. Port the views and
  wording from this file, but not its scores: `../HANDOFF.md` lists what's made up.
- **The fixture pipeline** runs in this order:
  1. `routes.py` fetches loops from the public OSRM bike router.
  2. `fixtures.py` adds EU-DEM elevation and writes JSON shaped like the API's.
  3. The result is `data/fixtures.js`.
  4. `slim.js` and `elev.js` write the files in `up/map/`.

### `data/fixtures.js`: the fixtures

The fixtures are shaped like the `docs/api.md` responses, so the app can use them as test data.

## Regenerating

Run these from `web/design`:

```sh
python3 gen/proto.py                              # also writes gen/proto-check.js (ignored)
python3 gen/boards.py                             # needs Playwright, Chrome and up/support.js
node gen/slim.js                                  # data/fixtures.js → up/map/routes.js
node gen/elev.js data/fixtures.js up/map/elev.js
```

## Viewing

The `.dc.html` files need `support.js`, the project's runtime, saved next to them in `up/`.

`support.js` isn't checked in; `.gitignore` ignores it. There are two ways to view the files:

- open them in the project
- copy `project/support.js` from the artifact's files, then serve the folder with
  `python3 -m http.server -d up`

## Editing the project

1. Edit `gen/`, or the `.css` and `.js` files in `up/`.
2. Regenerate.
3. Update the artifact with the changed files only. Each file in `up/` is `project/<file>` there.
   Check that nobody has edited the project since this copy was taken.

The project's markup rules:

- Close every element, and self-close void elements.
- Use double quotes for attributes.
- Put a `data-screen-label` on each screen.
- Don't use `scrollIntoView`.
- Don't put text holes inside `<svg>`.
- Never upload `support.js`.

Two more rules:

- **Never use the AnyVan design system.** The project has it auto-attached under `_ds/`, so ignore
  that folder.
- **Never put a preview's `serve_url` in the repo or in chat.** That means any
  `*.claudeusercontent.com` link. Share only the claude.ai link.
