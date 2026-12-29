const h = React.createElement
const mins = (t) => +t.slice(0, 2) * 60 + +t.slice(3)
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
const clamp = (v, a = 0, b = 100) => Math.max(a, Math.min(b, v))
// The 15 fixture routes (SPEC §13): name, km, departs, back by, start/finish °C, wind, mean wind km/h,
// climb m, unpaved %, from cycle.travel.
const R = Object.fromEntries(Object.entries({
  '6b8b1863': ['Ripley café loop', 49.6, '10:00', '12:30', 10, 13, 'SW 18', 18, 267, 4, 1],
  '4e5ad57f': ['Windsor Great Park', 62.9, '09:30', '12:25', 9, 13, 'SW 18', 18, 225, 12, 1],
  c93c3293: ['Thames to Walton', 24.0, '11:00', '12:10', 12, 13, 'SW 18', 18, 59, 46, 1],
  '1eaf3c4f': ['Box Hill via Leatherhead', 55.7, '09:30', '12:20', 9, 12, 'gusts 32', 20, 488, 4, 1],
  b070c882: ['Richmond Park laps', 14.6, '12:00', '12:45', 13, 14, 'SW 20', 20, 119, 3, 1],
  '9e2b57c8': ['Esher & Claygate lanes', 29.0, '11:30', '12:55', 12, 13, 'SW 19', 19, 196, 2, 1],
  c5b155ac: ['Hampton Court & Bushy Park', 10.0, '13:00', '13:30', 13, 14, 'SW 21', 21, 51, 18, 1],
  e8d1896c: ['Runnymede & Staines', 52.1, '10:00', '12:25', 10, 13, 'SW 22', 22, 87, 21, 0],
  c8377ae3: ['Wimbledon Common', 21.7, '12:30', '13:35', 13, 14, 'gusts 34', 22, 131, 24, 1],
  fdbf61dc: ['Ham & Petersham riverside', 10.7, '13:30', '14:00', 14, 14, 'W 24', 24, 44, 38, 1],
  bcb8871c: ['Epsom Downs & Headley', 45.2, '09:00', '11:30', 9, 12, 'SW 22', 22, 416, 6, 0],
  a93550f3: ['Leith Hill & the Surrey Hills', 84.8, '08:30', '13:40', 9, 13, 'SW 20', 20, 1072, 9, 1],
  ce0800ee: ['Barnes & Putney Bridge', 21.5, '11:00', '12:05', 12, 13, 'SW 18', 18, 103, 27, 1],
  '7376c6f8': ["Chertsey & St Ann's Hill", 47.5, '10:00', '12:10', 10, 13, 'SW 20', 20, 79, 8, 1],
  cc320e1e: ['Ranmore Common', 55.8, '09:30', '12:20', 9, 12, 'SW 22', 22, 517, 7, 1],
}).map(([k, [name, km, dep, end, lo, hi, wt, w, climb, unp, src]]) => [k, { name, km, dep, end, lo, hi, wt, w, climb, unp, src, short: name.replace(/ (café|Great|to|via|Park|&|Common|Downs|Court).*/, '') }]))
const RIPLEY = '6b8b1863'
const LEITH = 'a93550f3'
const DEFAULT = ['6b8b1863', '4e5ad57f', 'c93c3293', '1eaf3c4f', 'b070c882', '9e2b57c8', 'c5b155ac', 'e8d1896c', 'c8377ae3', 'fdbf61dc', 'bcb8871c']
// Saturday's scores at the default preferences; the library's three are what they'd score once added.
const BASE = { '6b8b1863': 92, '4e5ad57f': 79, c93c3293: 76, '1eaf3c4f': 71, b070c882: 68, '9e2b57c8': 66, c5b155ac: 63, e8d1896c: 61, c8377ae3: 57, fdbf61dc: 52, bcb8871c: 44, ce0800ee: 73, '7376c6f8': 64, cc320e1e: 59, a93550f3: 77 }
// Each day's best over the default shortlist, Sat 24 to Fri 30 Oct. Tuesday rains all day: nothing scores.
const T = [92, 72, 58, null, 47, 66, 74]
const DAY = ['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri']
const LONG = ['Saturday', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']
// ponytail: other days are Saturday shifted to T[d] plus a fixed jitter per route; departures and weather stay Saturday's.
const hash = (s) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)
const raw = (k, d) => (d ? Math.min(BASE[k], 84) - (84 - T[d]) + (hash(k + d) % 11) - 5 : BASE[k])
const SHIFT = T.map((t, d) => (t == null ? 0 : t - Math.max(...DEFAULT.map((k) => raw(k, d)))))
// The same ride on another day, or setting off at another time: a little warmer or windier than Saturday's.
const WARM = [0, 1, -1, 0, -2, 0, 1], BLOW = [0, -2, 3, 0, 4, 1, -3]
const on = (k, d, t) => {
  const r = R[k]
  const t0 = mins(r.dep)
  const at = t ?? t0
  const up = WARM[d] + clamp(Math.round((at - t0) / 90), -2, 2)
  const w = r.w + BLOW[d]
  return { ...r, dep: hhmm(at), end: hhmm(at + mins(r.end) - t0), lo: r.lo + up, hi: r.hi + up, w, wt: r.wt.startsWith('gusts') ? `gusts ${Math.min(35, w + 12)}` : r.wt.replace(/\d+/, w) }
}
const date = (i) => `${DAY[i]} ${24 + i} Oct`
// A ride's window: the usual one from Preferences, any daylight, or its own times. `w` is { m: 'usual' | 'day' | 'own', a, b }.
const winOf = (w) => (w.m === 'usual' ? [540, 840] : w.m === 'day' ? [465, 1065] : [w.a, w.b])
const winText = (w) => (w.m === 'usual' ? 'Usual, 09:00–14:00' : w.m === 'day' ? 'Any daylight' : `${hhmm(w.a)}–${hhmm(w.b)}`)
const band = (s) => (s >= 75 ? 'great' : s >= 60 ? 'good' : s >= 50 ? 'fair' : 'notrec')
// Route identity colours (SPEC §6.2), slot order: the first slots are the most distinct, so a short shortlist
// is always easy to tell apart. The map stays light, so lines use these; panels use var(--route-n), lighter in dark mode.
const HUES = ['#026fd7', '#fd7306', '#a30362', '#07bba4', '#935f05', '#a989ff', '#7704aa', '#eb3067', '#088963', '#942300', '#0695b5', '#ff7c8a']
const WORD = { great: 'Great', good: 'Good', fair: 'Fair', notrec: 'Not recommended' }
const DELTA = { '4e5ad57f': '▲ 1', '1eaf3c4f': '▼ 2' }
// Peak gusts, km/h. Epsom's are past the default 35 km/h limit.
const gustOf = (k, scene) => (k === 'bcb8871c' ? 38 : Math.min(35, R[k].w + 12)) + (scene === 'limits' ? 12 : 0)
// Surface water left by the night's rain (docs/dry-roads.md): the wet stretches as fractions of the way round, and
// the points the API takes off when Prefer Dry Roads is on. The page never works out or shows those points.
const ROADS = {
  '6b8b1863': [[[0, 0.4]], 5], '4e5ad57f': [[[0.12, 0.3], [0.5, 0.62]], 4], c93c3293: [[[0.02, 0.9]], 10], '1eaf3c4f': [[[0.3, 0.34]], 0],
  b070c882: [[], 0], '9e2b57c8': [[[0.6, 0.64]], 0], c5b155ac: [[[0.2, 0.7]], 6], e8d1896c: [[[0.1, 0.3], [0.7, 0.8]], 4], c8377ae3: [[[0, 0.25], [0.5, 0.75]], 6],
  fdbf61dc: [[[0, 0.85]], 10], bcb8871c: [[], 0], ce0800ee: [[[0.3, 0.5]], 3], '7376c6f8': [[], 0], cc320e1e: [[[0.4, 0.5]], 2], a93550f3: [[[0.2, 0.35]], 3],
}
// The headline rules from the extension's handoff v12, in its order.
const roadsOf = (k) => {
  const wet = ROADS[k][0]
  const km = R[k].km
  const share = wet.reduce((a, [x, y]) => a + y - x, 0)
  const longest = Math.max(0, ...wet.map(([x, y]) => (y - x) * km))
  const water = !(share < 0.1 && longest <= 3)
  const headline = !water ? 'Mostly dry roads throughout'
    : share >= 0.8 ? 'Surface water on most of the route'
    : wet[0][0] === 0 && wet[0][1] >= 0.8 * share ? `Surface water for the first ${Math.max(5, Math.round((wet[0][1] * km) / 5) * 5)} km`
    : `Surface water on about ${Math.max(10, Math.round(share * 10) * 10)}% of the route`
  const cuts = [0, ...wet.flat(), 1]
  const segs = cuts.slice(1).map((b, i) => ({ k: i % 2 ? 'water' : 'dry', l: (cuts[i] * 100).toFixed(1), w: ((b - cuts[i]) * 100).toFixed(1) })).filter((g) => +g.w > 0)
  return { water, headline, segs, label: `${headline}, from start to finish` }
}
// Each day's hourly chance of rain (%) and amount (mm): Monday is showery and Wednesday is wet.
const RAIN = { 2: { 9: [10, 0], 10: [25, 0.1], 11: [55, 0.6], 12: [70, 1.8], 13: [45, 0.5] }, 4: { 9: [65, 1.2], 10: [80, 2.4], 11: [70, 4.2], 12: [50, 0.8], 13: [30, 0.2] } }
const FINE = { 12: [5, 0], 13: [5, 0] }
// The rain wording (extension handoff v7, 25b): wet from a 40% chance, likely from 60%, dry under 20%.
const rainOf = (k, d) => {
  const r = R[k]
  if (!r.dep) return null
  const hours = []
  for (let t = Math.floor(mins(r.dep) / 60); t * 60 < mins(r.end); t++) {
    const [chance, mm] = (RAIN[d] || FINE)[t] || [0, 0]
    const lvl = [0.1, 1, 4].filter((x) => mm >= x).length
    hours.push({ t: `${String(t).padStart(2, '0')}:00`, chance, mm, lvl, word: ['None', 'Light', 'Moderate', 'Heavy'][lvl], cls: `l${lvl}${chance >= 40 ? ' wet' : ''}` })
  }
  const most = Math.max(...hours.map((x) => x.chance))
  const start = hours.findIndex((x) => x.chance >= 40)
  const out = { hours, most, show: most >= 20, wet: start >= 0 }
  if (start < 0) return { ...out, text: most < 20 ? 'Dry' : 'Small chance of rain', icon: most < 20 ? 'icon-droplet-off' : 'icon-droplet', headline: most < 20 ? 'Dry ride' : 'Rain unlikely', sentence: most ? `Chance of rain stays under ${most < 20 ? 20 : 40}% for the whole ride.` : 'No rain expected for the ride.' }
  const peak = hours.reduce((a, x) => (x.mm > a.mm ? x : a))
  const odds = `${peak.mm < 1 ? 'Drizzle' : 'Rain'} ${most >= 60 ? 'likely' : 'possible'}`
  const headline = `${odds} ${start ? `from about ${hours[start].t}` : 'from the start'}`
  const easing = hours.findIndex((x, i) => i > start && x.chance < 40)
  return { ...out, text: `${odds} ${start ? hours[start].t : 'at start'}`, icon: 'icon-cloud-rain', headline, sentence: `${easing > 0 ? `Easing by about ${hours[easing].t}. ` : ''}Heaviest around ${peak.t}: ${peak.word.toLowerCase()}, ${peak.mm} mm in the hour, ${peak.chance}% chance.` }
}
// Satin gold on scores of 90 and above (extension handoff v13), on the number only: the line under it is the
// route's colour. The light drifts on the two big numbers; everywhere else the gold is still.
const gold = (v, live) => (v >= 90 ? (live ? 'gold live' : 'gold') : '')
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const OCT = 9
// Minutes as the panel says them, and the evening window the "No ride fits" case uses.
const needs = (r) => {
  const m = Math.round((r.dep ? mins(r.end) - mins(r.dep) : 310) / 5) * 5
  return `Needs about ${m >= 60 ? `${Math.floor(m / 60)} h ` : ''}${m % 60 ? `${m % 60} min` : ''}`.trim()
}
const PATCHY = ['e8d1896c', 'c8377ae3', 'fdbf61dc']
// A GPX upload without heights, in the "No elevation data" case.
const FLAT = 'e8d1896c'
// Cases with no scores at all: the first load, a first load that failed, and signed out.
const BLANK = ['first', 'failed', 'out']
const LIMITS = { head: 20, cross: 25, gustMax: 35 }
// Wind along every route, as fractions of the way round (SPEC §6.8): t tailwind, c crosswind, h headwind.
const STRETCH = [['c', 0, 0.1], ['h', 0.1, 0.38], ['c', 0.38, 0.54], ['t', 0.54, 1]]
const WIND_C = { t: 'var(--band-great)', c: 'var(--status-crosswind)', h: 'var(--status-headwind)' }
const WIND_W = { t: 'Tailwind', c: 'Crosswind', h: 'Headwind' }
// The profile's plot is this wide in its 320 px drawing; the heights are labelled in what's left.
const PLOT = 284
const RAMP = [[-5, [13, 38, 140]], [4, [102, 178, 255]], [14, [52, 199, 89]], [21, [255, 204, 0]], [27, [255, 149, 0]], [33, [255, 59, 48]]]
const ramp = (t) => {
  for (let i = 1; i < RAMP.length; i++) {
    const [t0, c0] = RAMP[i - 1], [t1, c1] = RAMP[i]
    if (t <= t1) return `rgb(${c0.map((a, j) => Math.round(a + Math.max(0, (t - t0) / (t1 - t0)) * (c1[j] - a))).join(' ')})`
  }
  return 'rgb(255 59 48)'
}
const tpos = (t) => ((t + 5) / 40) * 100
const PAUSE = [['3 days', 'until Tue 27 Oct'], ['1 week', 'until Sat 31 Oct'], ['Until I resume', '']]
const PAD = { desk: { top: 72, right: 40, bottom: 140, left: 416 }, phone: { top: 112, right: 28, bottom: 596, left: 28 } }
const STEPS = [
  'You land on the best day: Saturday. Its best pick leads the panel, in gold because it scores 90 or more. Each route has its own colour: the line under its score matches its line on the map.',
  'Hover a line on the map. The glance card shows its score, the conditions and the verdict.',
  'Click a line, or a row in the panel, to open the route.',
  'Move along the elevation profile and a pin runs round the map. Run along the line on the map and the profile follows.',
  'Turn on Show wind on the map: the route redraws as headwind, crosswind and tailwind.',
  'Pick another day. The panel dims while the forecast is checked, then the new scores arrive.',
  'Add a library route to your full shortlist. Choose one to swap out: the lowest scorer is picked for you.',
  "Preferences, then Ideal Temperature: drag the low handle up and watch each route's fit change.",
  'Preferences, then Comfortable Wind: drag a handle on the dial, or choose Tailwind, and your rides re-rank.',
  "Turn on Prefer Dry Roads: routes still wet from the night's rain score lower, and their rain chip says Surface water. Open one to see where.",
  "Open a ride and choose a day under When to Ride: the scores there are that ride's own. Plan it, and it leads your list with that day's weather.",
  'Edit your library: tick the routes to delete and they turn red on the map. Deleting asks you first.',
  'Pause Ride On: the map goes quiet. Then Resume.',
]
const N = STEPS.length
const INIT = { view: 'home', dir: '', sel: null, day: 0, shownDay: 0, shortlist: [...DEFAULT, LEITH], library: ['ce0800ee', '7376c6f8', 'cc320e1e'], hue: Object.fromEntries([...DEFAULT, LEITH].map((k, i) => [k, i])), checking: [], stale: false, ideal: [11, 18], adaptive: false, cold: 4, hot: 28, monthly: false, month: OCT, byMonth: Array(12).fill(4), ...LIMITS, tail: false, dry: false, scene: 'ok', load: 2, climb: 'No Preference', plans: {}, rd: null, rw: null, timeOpen: false, ticked: [], ask: null, gone: [], paused: false, pauseFor: 1, pausedOnce: false, wind: false, scrub: null, scrubSrc: null, hover: [], glance: [], glanceDemo: false, rowHover: null, pop: null, toast: null, detent: 'medium', scrolled: false, q: '' }

class Component extends DCLogic {
  constructor(props) {
    super(props)
    this.state = { ...INIT, mode: innerWidth < 700 ? 'phone' : 'desk', theme: 'light', done: {} }
    this.timers = []
  }

  componentDidMount() {
    const el = document.querySelector('.proto [data-live]')
    if (!el) return setTimeout(() => this.componentDidMount(), 50)
    this.el = el
    // A logic hot swap mounts again: keep the one map, and send its callbacks to the newest logic.
    el._logic = this
    if (el._ctl) this.push()
    else if (!el._mounting) {
      el._mounting = true
      const go = () => {
        if (!(window.RideOnLive && window.RideOnMap && window.RIDE_ON_ROUTES && window.RIDE_ON_ELEV)) return setTimeout(go, 50)
        window.RideOnLive.mount(el, {
          pad: PAD[this.state.mode],
          onHover: (...a) => el._logic.onHover(...a),
          onSelect: (keys) => el._logic.onSelect(keys),
          onScrub: (t) => el._logic.onScrub(t),
          onReady: () => el._logic.onReady(),
        }).then((ctl) => {
          el._ctl = ctl
          el._logic.push()
        })
      }
      go()
    }
    if (!window.__rideOnProto) {
      window.__rideOnProto = true
      const glass = () => (window.RideOnGlass ? window.RideOnGlass.watch(document.querySelector('.proto')) : setTimeout(glass, 50))
      document.fonts.ready.then(glass)
      // The phone frame scales down to fit short windows.
      const k = () => document.querySelector('.proto')?.style.setProperty('--k', Math.min(1, (innerHeight - 32) / 852))
      addEventListener('resize', k)
      k()
    }
  }

  componentDidUpdate() {
    const p = this.prev || {}
    const s = (this.prev = this.state)
    this.push()
    const ctl = this.el?._ctl
    if (!ctl) return
    if (p.mode && p.mode !== s.mode) setTimeout(() => ctl.fit(s.sel, PAD[s.mode], 0), 60)
    else if (s.sel && p.sel !== s.sel) ctl.fit(s.sel, PAD[s.mode])
    else if (p.view === 'detail' && s.view !== 'detail') ctl.fit(null, PAD[s.mode])
    if (p.view !== s.view || p.sel !== s.sel) this.panelS()?.scrollTo(0, 0)
    if (p.glance !== s.glance) this.place()
  }

  later = (fn, ms) => {
    const id = setTimeout(fn, ms)
    this.timers.push(id)
    return id
  }
  mark = (n) => this.state.done[n] || this.setState({ done: { ...this.state.done, [n]: true } })
  step = () => {
    const { done, mode } = this.state
    for (let n = 1; n <= N; n++) if (!(done[n] || (n === 1 && Object.keys(done).length) || (n === 2 && mode === 'phone'))) return n
    return N + 1
  }
  panelS = () => document.querySelector('.proto aside .panel-s')

  // Days with nothing to choose: Tuesday's rain, and the ones a missing forecast or a wet week takes out.
  off = (d, s = this.state) => T[d] == null || s.scene === 'none' || BLANK.includes(s.scene) || (s.scene === 'patchy' && d > 4)
  // No heights in the route's file: no climb to show, and nothing to judge a climbing preference on.
  bare = (k, s = this.state) => s.scene === 'noele' && k === FLAT
  climbOf = (k) => (this.bare(k) ? '' : ` · ${R[k].climb} m climb`)
  coldNow = (s = this.state) => (s.monthly ? s.byMonth[OCT] : s.cold)
  // Which hard limit a ride goes past, in words, or ''.
  below = (k, s = this.state) => {
    const g = gustOf(k, s.scene)
    const cold = this.coldNow(s)
    return s.gustMax != null && g > s.gustMax ? `gusts ${g} km/h` : cold != null && R[k].lo < cold ? `low of ${R[k].lo}°` : s.hot != null && R[k].hi > s.hot ? `high of ${R[k].hi}°` : ''
  }
  // The API ranks rides inside the limits first, then by score.
  rank = (keys, sc) => [...keys].sort((a, b) => !!this.below(a) - !!this.below(b) || sc[b] - sc[a])
  // The rain chip for a ride: water only when it lowered the score and no rain is expected anyway.
  chipOf(k, d) {
    const rain = rainOf(k, d)
    const water = this.state.dry && !rain.wet && roadsOf(k).water
    return { water, rain: water ? '' : rain.text, rainIcon: rain.icon, rainCls: rain.wet ? 'chip wet' : 'chip', line: water ? 'surface water' : rain.text.toLowerCase() }
  }

  // What one ride scores on a day at its best start, or undefined when there's no score to give.
  scoreOn(k, d, s = this.state) {
    if (this.off(d, s)) return
    const [lo, hi] = s.ideal
    const r = R[k]
    // 7 points a degree outside the ideal range, relative to the default 11–18°.
    const dt = -7 * (Math.max(0, lo - r.lo) - Math.max(0, 11 - r.lo)) - 7 * (Math.max(0, r.hi - hi) - Math.max(0, r.hi - 18))
    const wind = -2 * (Math.max(0, r.w - s.head) - Math.max(0, r.w - 20)) - 2 * Math.max(0, Math.round(r.w * 0.7) - s.cross) + (s.tail ? clamp(r.w - 16, 0, 6) : 0)
    const season = s.adaptive ? Math.min(4, 2 * Math.max(0, lo - r.lo)) : 0
    if ((s.scene === 'patchy' && PATCHY.includes(k)) || (this.bare(k, s) && s.climb !== 'No Preference')) return
    return clamp(Math.round(raw(k, d) + SHIFT[d] + dt + wind + season - (s.dry && !rainOf(k, d).wet ? ROADS[k][1] : 0) - (s.scene === 'limits' ? 24 : 0)))
  }
  scoresFor(d, s = this.state) {
    // Leith Hill needs longer than the usual window.
    return Object.fromEntries(s.shortlist.filter((k) => k !== LEITH).map((k) => [k, this.scoreOn(k, d, s)]).filter(([, v]) => v != null))
  }
  // One ride on one day inside its own window: every start that fits, best first.
  starts(k, d, w) {
    const base = this.scoreOn(k, d)
    if (base == null) return []
    const t0 = mins(R[k].dep), len = mins(R[k].end) - t0
    const [a, b] = winOf(w)
    const out = []
    for (let t = Math.ceil(a / 30) * 30; t + len <= b; t += 30) out.push({ t, v: clamp(base - (t < t0 ? (t0 - t) / 10 : (t - t0) / 15)) })
    return out.map((x) => ({ ...x, v: Math.round(x.v) })).sort((x, y) => y.v - x.v || x.t - y.t)
  }
  // The day and window the open ride shows: what the rider's looking at, else its plan, else the list's day.
  looking = (k = this.state.sel, s = this.state) => ({ d: s.rd ?? s.plans[k]?.d ?? s.shownDay, w: s.rw ?? s.plans[k]?.w ?? { m: 'usual' } })

  push = () => {
    const s = this.state
    const ctl = this.el?._ctl
    if (!ctl) return
    const look = this.looking()
    const scored = s.sel && !s.paused && s.shortlist.includes(s.sel) && this.starts(s.sel, look.d, look.w).length > 0 && (s.stale || !s.checking.includes(s.sel))
    const colors = s.view === 'edit' ? s.ticked.map((k) => [k, '#d70015']) : s.shortlist.map((k) => [k, HUES[s.hue[k]]])
    ctl.set({ gone: s.gone, hide: s.scene === 'failed' || s.scene === 'out' || (s.scene === 'first' && s.load === 1), colors: s.paused && s.view !== 'edit' ? {} : Object.fromEntries(colors), sel: s.sel, hover: s.rowHover || s.hover[0] || null, wind: scored && s.wind ? STRETCH : null, scrub: s.view === 'detail' ? s.scrub : null, pin: s.view === 'detail' && s.scrub != null ? this.spot(s.sel, s.scrub) : '' })
  }

  // The glance card sits 16px from the cursor, flipped at the frame's edges (SPEC §6.7).
  place = () => {
    const f = document.querySelector('.proto .frame')
    if (!f || !this.pt) return
    const g = f.querySelector('.glance')
    const { x, y } = this.pt
    const gh = g?.offsetHeight || 170
    const gx = x + 16 + 252 > f.offsetWidth - 12 ? x - 16 - 252 : x + 16
    const gy = y + 16 + gh > f.offsetHeight - 12 ? y - 16 - gh : y + 16
    for (const [k, v] of [['--gx', gx], ['--gy', gy], ['--cx', x], ['--cy', y]]) f.style.setProperty(k, `${v}px`)
  }

  onReady = () => {
    this.setState({ ready: true })
    this.push()
  }
  byScore = (keys) => {
    const sc = this.state.paused ? {} : this.scoresFor(this.state.shownDay)
    return [...keys].sort((a, b) => (sc[b] ?? -1) - (sc[a] ?? -1))
  }
  onHover = (keys, x, y, demo) => {
    const s = this.state
    this.pt = { x, y }
    this.place()
    keys = this.byScore(keys)
    if (keys.join() === this.hk) return
    this.hk = keys.join()
    clearTimeout(this.gt)
    this.setState(s.scrubSrc === 'map' && !keys.includes(s.sel) ? { hover: keys, scrub: null, scrubSrc: null } : { hover: keys })
    const gk = s.mode === 'phone' || s.paused || s.view === 'edit' ? [] : keys.filter((k) => !(s.view === 'detail' && k === s.sel)).slice(0, 3)
    const show = () => {
      this.setState({ glance: gk, glanceDemo: !!demo })
      this.mark(2)
    }
    // 120ms in, 100ms grace on the way out; from one line straight to another, no delay.
    if (!gk.length) this.gt = setTimeout(() => this.setState({ glance: [], glanceDemo: false }), 100)
    else if (s.glance.length || demo) show()
    else this.gt = setTimeout(show, 120)
  }
  onSelect = (keys) => (this.state.view === 'edit' ? this.tick(keys[0]) : this.select(this.byScore(keys)[0]))
  onScrub = (t) => {
    if (this.state.view !== 'detail') return
    this.setState({ scrub: t, scrubSrc: 'map' })
    this.mark(4)
  }

  select = (k) => {
    if (!k) return
    this.hk = ''
    this.setState({ view: 'detail', dir: 'push', sel: k, rd: null, rw: null, timeOpen: false, wind: false, scrub: null, scrubSrc: null, glance: [], glanceDemo: false, hover: [], rowHover: null, pop: null, scrolled: false })
    this.mark(3)
  }
  goHome = () => this.setState({ rd: null, rw: null, timeOpen: false, ticked: [], detent: this.state.view === 'detail' ? this.state.detent : 'medium', view: 'home', dir: 'pop', sel: null, wind: false, scrub: null, scrubSrc: null, scrolled: false })
  // On a phone, Preferences opens the sheet to its large detent: settings need the room.
  openPrefs = () => this.setState({ view: 'prefs', dir: 'push', sel: null, scrolled: false, detent: 'large' })
  openEdit = () => this.setState({ view: 'edit', dir: 'push', sel: null, ticked: [], glance: [], scrolled: false, detent: 'large' })
  tick = (k) => this.setState({ ticked: this.state.ticked.includes(k) ? this.state.ticked.filter((x) => x !== k) : [...this.state.ticked, k] })
  askDelete = (keys) => this.setState({ ask: keys, glance: [] })
  // ponytail: gone for good, like the API's; Restart brings them back.
  deleteNow = () => {
    const s = this.state
    const keep = (k) => !s.ask.includes(k)
    const only = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => keep(k)))
    this.goHome()
    this.setState({ ask: null, gone: [...s.gone, ...s.ask], shortlist: s.shortlist.filter(keep), library: s.library.filter(keep), hue: only(s.hue), plans: only(s.plans) })
    this.toast(s.ask.length > 1 ? `Deleted ${s.ask.length} routes` : `Deleted ${R[s.ask[0]].name}`, false)
    this.mark(12)
  }
  // Planning a ride keeps its day and window, and puts the list on that day.
  planIt = () => {
    const s = this.state
    const { d, w } = this.looking()
    this.setState({ plans: { ...s.plans, [s.sel]: { d, w } }, rd: null, rw: null, day: d, shownDay: d, timeOpen: false })
    this.mark(11)
  }
  unplan = () => {
    const { d, w } = this.looking()
    const { [this.state.sel]: _, ...plans } = this.state.plans
    this.setState({ plans, rd: d, rw: w })
  }
  setWin = (w) => this.setState({ rw: w })
  // Its own times move in half hours, and never cross.
  stepWin = (end, by) => {
    const [a0, b0] = winOf(this.looking().w)
    const a = Math.ceil(a0 / 30) * 30, b = Math.floor(b0 / 30) * 30
    this.setWin(end ? { m: 'own', a, b: clamp(b + by, a + 30, 1200) } : { m: 'own', a: clamp(a + by, 360, b - 30), b })
  }
  openIdeal = () => this.setState({ view: 'ideal', dir: 'push', scrolled: false })
  openWind = () => this.setState({ view: 'wind', dir: 'push', scrolled: false })
  backToPrefs = () => this.setState({ view: 'prefs', dir: 'pop', scrolled: false })

  // A new day: the panel keeps the old day, dimmed, until the forecast is in (SPEC §7.7).
  setDay = (i) => {
    const s = this.state
    if (this.off(i) || i === s.day || s.paused) return
    clearTimeout(this.dt)
    this.setState({ day: i, checking: s.shortlist.filter((k) => k !== LEITH), stale: true })
    this.dt = this.later(() => {
      this.setState({ shownDay: this.state.day, checking: [], stale: false })
      if (this.state.day) this.mark(6)
    }, 1400)
  }
  check = (keys, ms = 1200) => {
    this.setState({ checking: [...new Set([...this.state.checking, ...keys])] })
    this.later(() => this.setState({ checking: this.state.checking.filter((k) => !keys.includes(k)) }), ms)
  }

  // A shortlist holds 12 (SPEC §7.3): a 13th asks which to swap out, the lowest scorer that isn't planned chosen for you.
  addLib = (k, e) => {
    e?.stopPropagation()
    const s = this.state
    if (s.shortlist.length < 12) {
      // The lowest free colour slot; a route keeps its colour for as long as it's shortlisted.
      const used = Object.values(s.hue)
      this.setState({ shortlist: [...s.shortlist, k], library: s.library.filter((x) => x !== k), hue: { ...s.hue, [k]: HUES.findIndex((_, i) => !used.includes(i)) } })
      return this.check([k])
    }
    const sc = this.scoresFor(s.shownDay)
    this.setState({ pop: { add: k, out: Object.keys(sc).filter((x) => !s.plans[x]).sort((a, b) => sc[a] - sc[b])[0] || LEITH }, glance: [] })
  }
  swap = () => {
    const s = this.state
    const { add, out } = s.pop
    this.snap = { shortlist: s.shortlist, library: s.library, hue: s.hue, plans: s.plans }
    const { [out]: slot, ...hue } = s.hue
    const { [out]: _p, ...plans } = s.plans
    this.setState({ pop: null, plans, shortlist: s.shortlist.map((k) => (k === out ? add : k)), library: [...s.library.filter((k) => k !== add), out], hue: { ...hue, [add]: slot } })
    this.check([add])
    this.toast(`${R[out].name} moved to your library`)
    this.mark(7)
  }
  remove = () => {
    const s = this.state
    this.snap = { shortlist: s.shortlist, library: s.library, hue: s.hue, plans: s.plans }
    const { [s.sel]: _, ...hue } = s.hue
    const { [s.sel]: _p, ...plans } = s.plans
    this.goHome()
    this.setState({ shortlist: s.shortlist.filter((k) => k !== s.sel), library: [s.sel, ...s.library], hue, plans })
    this.toast(`Removed ${R[s.sel].name} from your shortlist`)
  }
  toast = (text, undo = true) => {
    clearTimeout(this.tt)
    this.setState({ toast: { text, undo } })
    this.tt = this.later(() => this.setState({ toast: null }), 5000)
  }
  undo = () => {
    if (this.snap) this.setState({ ...this.snap, toast: null })
    this.snap = null
  }

  togglePause = () => (this.state.paused ? this.resume() : this.setState({ paused: true, pausedOnce: true, glance: [], hover: [], wind: false }))
  resume = () => {
    const s = this.state
    this.setState({ paused: false })
    this.check(s.shortlist.filter((k) => k !== LEITH), 1400)
    if (s.pausedOnce) this.mark(N)
  }

  // Ideal Temperature: the nearer handle follows the pointer, -5° to 35°, at least a degree apart.
  rangeAt = (e) => {
    const el = e.currentTarget
    const r = el.getBoundingClientRect()
    const w = el.offsetWidth
    return clamp(Math.round(-5 + (40 * (((e.clientX - r.left) * w) / r.width - 14)) / (w - 28)), -5, 35)
  }
  rangeDown = (e) => {
    const v = this.rangeAt(e)
    const [lo, hi] = this.state.ideal
    this.drag = Math.abs(v - lo) <= Math.abs(v - hi) ? 0 : 1
    e.currentTarget.setPointerCapture(e.pointerId)
    this.setIdeal(v)
  }
  rangeMove = (e) => this.drag != null && this.setIdeal(this.rangeAt(e))
  rangeUp = () => (this.drag = null)
  setIdeal = (v) => {
    const [lo, hi] = this.state.ideal
    const next = this.drag ? [lo, Math.max(v, lo + 1)] : [Math.min(v, hi - 1), hi]
    if (next[0] === lo && next[1] === hi) return
    this.setState({ ideal: next })
    if (next[0] !== 11 || next[1] !== 18) this.mark(8)
  }

  // Switches and steppers that re-rank: the scores follow as you go.
  dryGo = () => {
    const dry = !this.state.dry
    this.setState({ dry })
    if (dry) this.mark(10)
  }
  adaptiveGo = () => this.setState({ adaptive: !this.state.adaptive })
  // On: today's limit in every month, to change month by month. Off: this month's. Nothing is filled in for
  // the rider, as on iOS.
  monthlyGo = () => {
    const s = this.state
    if (!s.monthly && s.cold == null) return
    this.setState(s.monthly ? { monthly: false, cold: s.byMonth[OCT] } : { monthly: true, month: OCT, byMonth: Array(12).fill(s.cold) })
  }
  // Below -10° or above 40° the limit comes off (null), and the first step the other way brings it back.
  step1 = (v, by, lo, hi, off) => {
    if (v == null) return Math.sign(by) === off ? null : off < 0 ? lo : hi
    const next = v + by
    return (off < 0 && next < lo) || (off > 0 && next > hi) ? null : clamp(next, lo, hi)
  }
  stepCold = (by) => {
    const s = this.state
    if (s.monthly) this.setState({ byMonth: s.byMonth.map((v, i) => (i === s.month ? this.step1(v, by, -10, 20, -1) : v)) })
    else this.setState({ cold: this.step1(s.cold, by, -10, 20, -1) })
  }
  setLimit = (key, v) => {
    if (v === this.state[key]) return
    this.setState({ [key]: v })
    this.mark(9)
  }
  // The dial: 2.4 px per km/h around (150, 146). Drag the nearest handle, or the dashed ring.
  dialAt = (e) => {
    const b = e.currentTarget.querySelector('svg').getBoundingClientRect()
    const k = 300 / b.width
    return [(e.clientX - b.left) * k - 150, (e.clientY - b.top) * k - 146]
  }
  dialDown = (e) => {
    const { head, cross, gustMax } = this.state
    const [x, y] = this.dialAt(e)
    const near = [['head', Math.hypot(x, y + head * 2.4)], ['cross', Math.hypot(Math.abs(x) - cross * 2.4, y)], ['gustMax', gustMax == null ? Infinity : Math.abs(Math.hypot(x, y) - Math.min(gustMax, 50) * 2.4) + 6]].sort((a, b) => a[1] - b[1])[0]
    if (near[1] > 30) return
    this.grab = near[0]
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  dialMove = (e) => {
    if (!this.grab) return
    const [x, y] = this.dialAt(e)
    const v = (this.grab === 'head' ? -y : this.grab === 'cross' ? Math.abs(x) : Math.hypot(x, y)) / 2.4
    this.setLimit(this.grab, this.grab === 'gustMax' ? clamp(Math.round(v), 20, 50) : clamp(Math.round(v), 5, 40))
  }
  dialUp = () => (this.grab = null)
  setScene = (e) => {
    const scene = e.target.value
    const s = this.state
    clearTimeout(this.lt)
    this.setState({ scene, view: 'home', dir: '', sel: null, pop: null, glance: [], paused: false, detent: 'medium', load: 1, climb: scene === 'noele' ? 'Flatter' : 'No Preference', ...(this.off(s.day, { ...s, scene }) ? { day: 0, shownDay: 0 } : {}) })
    // The map rests on Great Britain until the routes are in, then flies to them.
    if (scene === 'first' || scene === 'failed') this.el?._ctl?.fit('gb', PAD[s.mode], 0)
    else if (s.scene === 'first' || s.scene === 'failed') this.el?._ctl?.fit(null, PAD[s.mode], 0)
    if (scene === 'first')
      this.lt = this.later(() => {
        this.setState({ load: 2 })
        this.el?._ctl?.fit(null, PAD[this.state.mode])
        this.lt = this.later(() => this.setState({ scene: 'ok' }), 2200)
      }, 1800)
  }
  loadAgain = () => this.setScene({ target: { value: 'first' } })
  signIn = () => this.setScene({ target: { value: 'ok' } })
  climbGo = () => this.state.scene === 'noele' && this.setState({ climb: this.state.climb === 'Flatter' ? 'No Preference' : 'Flatter' })
  retry = () => {
    this.setState({ scene: 'ok' })
    this.check(this.state.shortlist.filter((k) => k !== LEITH), 1400)
  }

  onProf = (e) => {
    const r = e.currentTarget.getBoundingClientRect()
    this.setState({ scrub: clamp(((e.clientX - r.left) / r.width) * (320 / PLOT), 0, 1), scrubSrc: 'prof' })
    this.mark(4)
  }
  offProf = () => this.state.scrubSrc === 'prof' && this.setState({ scrub: null, scrubSrc: null })
  runScrub = () => {
    const t0 = performance.now()
    const tick = (now) => {
      const k = clamp((now - t0) / 2500, 0, 1)
      this.setState({ scrub: 0.62 * (1 - (1 - k) ** 2), scrubSrc: 'demo' })
      if (k < 1) this.raf = requestAnimationFrame(tick)
      else this.mark(4)
    }
    this.raf = requestAnimationFrame(tick)
  }
  onScroll = (e) => {
    const sc = e.currentTarget.scrollTop > 40
    if (sc !== this.state.scrolled) this.setState({ scrolled: sc })
  }
  // The sheet's grabber: a tap toggles the detent, a drag picks one (SPEC §5.2).
  grabDown = (e) => {
    this.gy = e.clientY
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  grabUp = (e) => {
    if (this.gy == null) return
    const dy = e.clientY - this.gy
    const d = this.state.detent
    this.gy = null
    this.setState({ detent: Math.abs(dy) < 6 ? (d === 'large' ? 'medium' : 'large') : dy < -20 ? 'large' : dy > 20 ? 'medium' : d })
  }

  restart = () => {
    this.timers.forEach(clearTimeout)
    this.timers = []
    cancelAnimationFrame(this.raf)
    this.snap = null
    this.hk = ''
    this.setState({ ...INIT, done: {} })
    this.el?._ctl?.fit(null, PAD[this.state.mode])
  }
  doIt = () => {
    const s = this.state
    const ctl = this.el?._ctl
    if (!ctl) return
    const first = s.shortlist.includes(RIPLEY) ? RIPLEY : s.shortlist[0]
    const ripley = () => (s.view === 'detail' && s.sel === first) || this.select(first)
    const reveal = (sel, then) => this.later(() => {
      const ps = this.panelS()
      const el = ps?.querySelector(sel)
      if (el) ps.scrollTo({ top: ps.scrollTop + el.getBoundingClientRect().top - ps.getBoundingClientRect().top - 72, behavior: 'smooth' })
      then?.()
    }, 450)
    ;({
      1: () => {
        ctl.fit(null, PAD[s.mode])
        this.mark(1)
      },
      2: () => {
        if (s.view !== 'home') this.goHome()
        this.later(() => {
          const p = ctl.project('c93c3293', 0.42)
          this.hk = ''
          this.onHover(['c93c3293'], p.x, p.y, true)
        }, s.view === 'home' ? 0 : 900)
      },
      3: ripley,
      4: () => {
        ripley()
        reveal('.prof', () => this.later(this.runScrub, 400))
      },
      5: () => {
        ripley()
        this.setState({ wind: true })
        this.mark(5)
        reveal('.wcard')
      },
      6: () => {
        if (s.view !== 'home') this.goHome()
        this.later(() => this.setDay(this.state.day === 1 ? 2 : 1), 400)
      },
      7: () => {
        if (s.pop) return this.swap()
        this.goHome()
        this.addLib(this.state.library[0])
      },
      8: () => {
        this.openIdeal()
        this.later(() => {
          this.drag = 0
          this.setIdeal(12)
          this.drag = null
        }, 600)
      },
      9: () => {
        this.openWind()
        this.later(() => {
          this.setState({ tail: true })
          this.mark(9)
        }, 700)
      },
      10: () => {
        this.openPrefs()
        this.later(() => this.state.dry || this.dryGo(), 700)
        this.later(this.goHome, 1800)
      },
      11: () => {
        this.select(s.shortlist.find((k) => k !== RIPLEY && k !== LEITH && k !== '4e5ad57f'))
        this.later(() => this.setState({ rd: 1 }), 900)
        this.later(this.planIt, 2000)
        this.later(this.goHome, 3200)
      },
      12: () => {
        if (s.ask) return this.deleteNow()
        this.openEdit()
        this.later(() => this.setState({ ticked: this.state.library.slice(0, 2) }), 700)
        this.later(() => this.askDelete(this.state.ticked), 1900)
      },
      [N]: () => {
        if (s.paused) return this.resume()
        this.openPrefs()
        this.later(this.togglePause, 600)
        this.later(this.goHome, 1800)
      },
    })[this.step()]?.()
  }

  // The score ring wears the route's colour, like its line on the map.
  ring(v, col) {
    const c = 2 * Math.PI * 28
    return h('div', { className: 'ringw' }, h('svg', { className: 'ring', width: 64, height: 64, viewBox: '0 0 64 64', 'aria-hidden': true },
      h('circle', { cx: 32, cy: 32, r: 28, className: 'ring-t' }),
      h('circle', { cx: 32, cy: 32, r: 28, className: 'ring-v', strokeDasharray: c.toFixed(1), strokeDashoffset: (c * (1 - v / 100)).toFixed(1), transform: 'rotate(-90 32 32)', style: { stroke: col } })), h('b', { className: gold(v, true) }, v))
  }
  forecast(k, d) {
    const r = R[k]
    const g = gustOf(k, this.state.scene)
    const wet = rainOf(k, d)
    const chance = (m) => (RAIN[d] || FINE)[Math.floor(m / 60)]?.[0] ?? 0
    const t0 = mins(r.dep)
    const dir = r.wt.startsWith('W') ? 'W' : 'SW'
    const kids = [h('span', { key: 'a' }), ...[0, 60, 120].map((m) => h('b', { key: m }, hhmm(t0 + m))), h('span', { key: 'b' }), ...(wet.wet ? [0, 60, 120].map((m) => (chance(t0 + m) >= 40 ? 'cloud-rain' : 'cloud')) : ['sun', 'cloud-sun', 'cloud-sun']).map((i, j) => h('i', { key: 'i' + j, className: `icon-${i}` }))]
    for (const [l, vs] of [['Temperature', [r.lo, Math.round((r.lo + r.hi) / 2), r.hi].map((t) => `${t}°`)], ['Wind, km/h', [r.w - 2, r.w, r.w + 1].map((w) => `${dir} ${w}`)], ['Gusts, km/h', [g - 4, g - 1, g]], ['Rain', [0, 60, 120].map((m) => `${chance(t0 + m)}%`)]])
      kids.push(h('span', { key: l, className: 'fl' }, l), ...vs.map((v, j) => h('span', { key: l + j }, v)))
    return h('div', { className: 'fc' }, kids)
  }
  sky(k, d) {
    const wet = rainOf(k, d).wet
    const r = R[k]
    const Y = '#ffcc00', H = 'color-mix(in srgb, #ffcc00 50%, transparent)', G = '#8e8e93'
    const parts = wet ? [[H, 10, 'Sunny intervals'], [G, 90, 'Cloudy']] : [[Y, 45, 'Sunny'], [H, 40, 'Sunny intervals'], [G, 15, 'Cloudy']]
    return h('div', { className: 'stack' },
      h('div', { className: 'sk' }, h('i', { className: wet ? 'icon-cloud' : 'icon-cloud-sun' }), wet ? 'Cloudy for most of the ride' : 'Sunny spells, cloudier towards the finish'),
      h('div', { className: 'share' }, h('div', { className: 'share-bar' }, parts.map(([c, w]) => h('span', { key: c, style: { flex: w, background: c } }))), h('div', { className: 'share-ends' }, h('span', null, r.dep), h('span', null, `~${r.end}`))),
      h('div', { className: 'legend' }, parts.map(([c, w, t]) => h('span', { key: t }, h('i', { style: { background: c } }), `${t} `, h('b', null, `~${w}%`)))))
  }
  // Air and feels like through the ride, against the rider's range and the usual for October (extension
  // handoff v9, 26b). The words judge what it feels like, as the API does.
  temp(k) {
    const r = R[k]
    const [lo, hi] = this.state.ideal
    const t0 = mins(r.dep), dur = mins(r.end) - t0
    const at = Array.from({ length: 13 }, (_, i) => i / 12)
    const air = (t) => r.lo + (r.hi - r.lo) * t
    const feels = (t) => air(t) - (1.1 + (r.w - 14) * 0.12) * (1 - 0.4 * t)
    // A half-cosine from October's average low (8°) at 05:00 to its high (15°) at 15:00.
    const usual = (t) => 8 + 7 * (0.5 - 0.5 * Math.cos((Math.PI * clamp((t0 + dur * t) / 60 - 5, 0, 10)) / 10))
    const mean = (f) => at.reduce((a, t) => a + f(t), 0) / at.length
    const zone = (t) => (feels(t) < lo ? 'cooler' : feels(t) > hi ? 'warmer' : 'in')
    const F = at.map(feels)
    const cool = Math.min(...F) < lo, warm = Math.max(...F) > hi
    const cross = at.find((t) => zone(t) !== zone(0))
    const when = cross && hhmm(Math.round((t0 + dur * (cross - 1 / 24)) / 10) * 10)
    const n0 = Math.round(Math.min(...F)), n1 = Math.round(Math.max(...F))
    const headline = zone(0) === zone(1) || cross == null
      ? zone(0) === 'in' ? 'Feels in your range the whole ride' : `Feels ${zone(0)} than your range the whole ride, ${n0 === n1 ? n0 : `${n0}–${n1}`}°`
      : zone(0) === 'in' ? `Feels in your range until about ${when}, then ${zone(1)}` : `Feels ${zone(0)} than your range (${zone(0) === 'cooler' ? `down to ${n0}` : `up to ${n1}`}°) until about ${when}, then in range to the finish`
    const diff = Math.round(mean(air) - mean(usual))
    const band = `${r.dep}–${r.end} is usually ${Math.round(usual(0))}–${Math.round(usual(1))}° in October`
    // The scale fits every line and both ends of the range, rounded out to 5°.
    const all = [...F, r.lo, r.hi, usual(0) - 2.5, usual(1) + 2.5, lo, hi]
    const bottom = Math.floor((Math.min(...all) - 1) / 5) * 5, top = Math.ceil((Math.max(...all) + 1) / 5) * 5
    const W = 284, H = 128, P = 12
    const X = (t) => +(t * W).toFixed(1), Y = (c) => +(P + ((top - c) / (top - bottom)) * H).toFixed(1)
    const line = (f) => at.map((t) => `${X(t)},${Y(f(t))}`).join(' ')
    const kids = [h('rect', { key: 'r', x: 0, width: W, y: Y(hi), height: Y(lo) - Y(hi), className: 'tc-range' })]
    for (let c = bottom; c <= top; c += 5) {
      kids.push(h('line', { key: `g${c}`, x1: 0, x2: W, y1: Y(c), y2: Y(c), className: 'gl' }))
      if ([lo, hi].every((e) => Math.abs(Y(e) - Y(c)) > 12)) kids.push(h('text', { key: `t${c}`, x: 320, y: Y(c) + 3.5, className: 'tc-tick' }, `${c}°`))
    }
    kids.push(h('polygon', { key: 'u', points: `${line((t) => usual(t) + 2.5)} ${at.toReversed().map((t) => `${X(t)},${Y(usual(t) - 2.5)}`).join(' ')}`, className: 'tc-usual' }))
    for (const e of [lo, hi]) kids.push(h('text', { key: `e${e}`, x: 320, y: Y(e) + 3.5, className: 'tc-edge' }, `${e}°`))
    kids.push(h('polyline', { key: 'f', points: line(feels), className: 'tc-feels' }), h('polyline', { key: 'a', points: line(air), className: 'tc-air' }))
    if (cool || warm) {
      const t = at[F.indexOf(cool ? Math.min(...F) : Math.max(...F))]
      kids.push(h('circle', { key: 'x', cx: clamp(X(t), 5, W - 5), cy: Y(feels(t)), r: 4, className: cool ? 'tc-ext cool' : 'tc-ext warm' }))
    }
    ;[[0, 'start'], [1, 'end']].forEach(([t, a]) => kids.push(h('circle', { key: `d${t}`, cx: t ? W - 4 : 4, cy: Y(air(t)), r: 4, className: 'tc-dot' }), h('text', { key: `l${t}`, x: t ? W : 0, y: Y(air(t)) - 9, textAnchor: a, className: 'tc-tag' }, `${air(t)}°`)))
    kids.push(h('text', { key: 'x0', x: 0, y: H + P + 20, className: 'tc-x' }, r.dep), h('text', { key: 'x1', x: W, y: H + P + 20, textAnchor: 'end', className: 'tc-x' }, `~${r.end}`))
    return {
      headline,
      usual: Math.abs(diff) < 1 ? `About usual: ${band}.` : `${Math.abs(diff)}° ${diff < 0 ? 'colder' : 'warmer'} than usual: ${band}.`,
      range: `Your range ${lo}–${hi}°`,
      chart: h('svg', { className: 'tchart', viewBox: `0 0 320 ${H + P + 24}`, role: 'img', 'aria-label': `${headline}. Air ${r.lo} to ${r.hi} degrees.` }, kids),
    }
  }
  // The wind envelope from the iOS app, at a fixed scale so a drag reads as distance.
  dial() {
    const { head, cross, gustMax, tail } = this.state
    const cx = 150, cy = 146, k = 2.4
    const none = gustMax == null
    // Past 50 km/h the ring waits at the edge and its label gives the number.
    const H = head * k, C = cross * k, G = (none ? 50 : Math.min(gustMax, 50)) * k
    const tl = Math.max(C, G * 0.94)
    const at = (r, deg) => [cx + r * Math.sin((deg * Math.PI) / 180), cy - r * Math.cos((deg * Math.PI) / 180)]
    const [gx, gy] = at(G + 7, 48)
    const right = gx > 218
    return h('svg', { className: 'dial', viewBox: '0 0 300 292', role: 'img', 'aria-label': `Happy with ${head} km/h of headwind, ${cross} of crosswind and any tailwind. ${none ? 'No gust limit' : `Gust limit ${gustMax}`}.` },
      [10, 20, 30, 40, 50].map((v) => h('circle', { key: v, cx, cy, r: v * k, className: 'dl-r' })),
      h('path', { key: 'ax', d: `M${cx} ${cy - 120}V${cy + 120}M${cx - 120} ${cy}H${cx + 120}`, className: 'dl-r' }),
      h('path', { key: 'e', d: `M${cx - C} ${cy}A${C} ${H} 0 0 1 ${cx + C} ${cy}A${C} ${tl} 0 0 1 ${cx - C} ${cy}Z`, className: 'dl-e' }),
      tail && h('path', { key: 't', d: `M${cx + C} ${cy}A${C} ${tl} 0 0 1 ${cx - C} ${cy}Z`, className: 'dl-t' }),
      !none && h('circle', { key: 'g', cx, cy, r: G, className: 'dl-g' }),
      h('path', { key: 'you', d: `M${cx} ${cy + 9}V${cy - 8}M${cx - 6} ${cy - 2}L${cx} ${cy - 8}L${cx + 6} ${cy - 2}`, className: 'dl-y' }),
      [[cx, cy - H], [cx - C, cy], [cx + C, cy]].map(([x, y], i) => h('circle', { key: `h${i}`, cx: x, cy: y, r: 6.5, className: 'dl-h' })),
      h('text', { key: 'l1', x: cx, y: 14, className: 'dl-l mid' }, `Headwind ${head}`),
      h('text', { key: 'l2', x: cx - C - 13, y: cy - 8, textAnchor: 'end', className: 'dl-l' }, cross),
      h('text', { key: 'l3', x: cx + C + 13, y: cy - 8, textAnchor: 'start', className: 'dl-l' }, cross),
      h('text', { key: 'l4', x: right ? 300 : gx, y: right ? 40 : gy, textAnchor: right ? 'end' : 'start', className: 'dl-s' }, none ? 'No gust limit' : `Gusts ${gustMax}`),
      h('text', { key: 'l5', x: cx, y: 286, className: tail ? 'dl-l on mid' : 'dl-s mid' }, tail ? 'Tailwind, preferred' : 'Tailwind, any'))
  }
  // A point part of the way round, in words: "31 km · 48 m", and the wind there when asked.
  spot(k, t, wind) {
    const e = window.RIDE_ON_ELEV?.[k]?.e
    return [`${Math.round(t * R[k].km)} km`, e && !this.bare(k) && `${e[Math.round(t * (e.length - 1))]} m`, wind && WIND_W[STRETCH.find(([, a, b]) => t >= a && t <= b)[0]]].filter(Boolean).join(' · ')
  }
  // Along the Route as the iPhone app draws it (SharedUI/RouteProfile.swift): the hills with their highest point,
  // over the wind on the same distance axis. Pointing at it marks the spot here and on the map.
  profile(k, scored, scrub) {
    const e = window.RIDE_ON_ELEV?.[k]?.e
    const bare = this.bare(k)
    if (!e || (bare && !scored)) return null
    const r = R[k]
    const n = e.length - 1
    const W = PLOT, top = 24, base = 118
    const max = Math.max(...e)
    const ymax = Math.max(100, Math.ceil(max / 100) * 100)
    const X = (t) => t * W
    const Y = (m) => base - (m * (base - top)) / ymax
    const fill = `elev-${this.state.theme}`
    const kids = []
    if (!bare) {
      const pts = e.map((m, i) => `${X(i / n).toFixed(1)},${Y(m).toFixed(1)}`).join(' ')
      kids.push(h('defs', { key: 'd' }, h('linearGradient', { id: fill, x1: 0, y1: 0, x2: 0, y2: 1 }, h('stop', { offset: 0, className: 'es0' }), h('stop', { offset: 1, className: 'es1' }))))
      for (const m of [0, ymax / 2, ymax]) kids.push(h('line', { key: `g${m}`, x1: 0, x2: W, y1: Y(m), y2: Y(m), className: 'gl' }), h('text', { key: `y${m}`, x: 320, y: Y(m) + 3.5, textAnchor: 'end' }, m === ymax ? `${m} m` : m))
      kids.push(h('polygon', { key: 'a', points: `0,${base} ${pts} ${W},${base}`, fill: `url(#${fill})` }), h('polyline', { key: 'l', points: pts, className: 'eline' }))
      if (scrub == null) {
        const x = X(e.indexOf(max) / n)
        kids.push(h('circle', { key: 'pd', cx: x, cy: Y(max), r: 3.5, className: 'dot' }), h('text', { key: 'pk', x: clamp(x, 14, W - 14), y: Y(max) - 8, textAnchor: 'middle', className: 'pk' }, `${max} m`))
      }
    }
    if (scored) STRETCH.forEach(([c, a, b], i) => kids.push(h('rect', { key: 'w' + i, x: X(a) + (a ? 1 : 0), y: 126, width: X(b) - X(a) - (a ? 1 : 0), height: 8, rx: 2, style: { fill: WIND_C[c] } })))
    // The unit rides on the last label: "0 10 20 30 40 km".
    const step = [2, 5, 10, 20].find((x) => r.km / x <= 6) || 20
    for (let km = 0; km < r.km; km += step) kids.push(h('text', { key: 'x' + km, x: X(km / r.km), y: scored ? 150 : 134, textAnchor: km ? 'middle' : 'start' }, r.km - km <= step ? `${km} km` : km))
    if (scrub != null) {
      const x = X(scrub)
      kids.push(h('line', { key: 'c', x1: x, x2: x, y1: bare ? 122 : top - 8, y2: scored ? 138 : base, className: 'cur' }), h('circle', { key: 'cd', cx: x, cy: bare ? 130 : Y(e[Math.round(scrub * n)]), r: 5, className: 'cur-dot' }))
    }
    const label = bare ? 'Wind along the route' : `Elevation along the route, from ${Math.min(...e)} to ${max} metres`
    return h('svg', { className: 'profile', viewBox: bare ? '0 120 320 34' : `0 0 320 ${scored ? 154 : 138}`, role: 'img', 'aria-label': label }, kids)
  }

  renderVals() {
    const s = this.state
    const isPhone = s.mode === 'phone'
    const theme = s.theme === 'dark' ? 'theme-dark' : 'theme-light'
    const sd = s.shownDay
    const all = this.scoresFor(sd)
    const sc = s.paused ? {} : all
    const chk = (k) => s.checking.includes(k) && !s.stale
    const q = s.q.trim().toLowerCase()
    const match = (k) => !q || R[k].name.toLowerCase().includes(q)
    // Planned rides show their own day and window whatever day the list is on, so they leave its ranking. On its
    // day, a planned ride takes the top card.
    const wait = s.scene === 'first'
    const plans = s.paused || wait ? [] : s.shortlist.filter((k) => s.plans[k]).map((k) => {
      const { d, w } = s.plans[k]
      const [b] = this.starts(k, d, w)
      return { k, d, v: b?.v, r: on(k, d, b?.t) }
    }).sort((a, b) => a.d - b.d || (b.v ?? 0) - (a.v ?? 0))
    const planned = (k) => plans.find((x) => x.k === k)
    const mine = plans.find((x) => x.d === sd && x.v != null && !chk(x.k))
    const ranked = this.rank(Object.keys(sc).filter((k) => !chk(k) && !planned(k)), sc)
    const best = mine ? null : ranked[0]
    const defaults = sd === 0 && s.ideal[0] === 11 && s.ideal[1] === 18 && !s.dry && !s.tail && !s.adaptive && Object.keys(LIMITS).every((k) => s[k] === LIMITS[k]) && s.scene !== 'limits'
    const verdict = (v, k) => (this.below(k) ? ['Below your minimums', 'icon-triangle-alert', 'low'] : s.scene === 'patchy' ? ["Couldn't check your minimums", 'icon-circle-alert', 'close'] : v >= 60 ? ['Meets your preferences', 'icon-circle-check', ''] : v >= 50 ? ['Close to your preferences', 'icon-circle-alert', 'close'] : ['Not one for today', 'icon-triangle-alert', 'low'])
    const hov = (k) => (s.rowHover === k || s.hover[0] === k ? 'hover' : '')
    const ev = (k) => ({ go: () => this.select(k), enter: () => this.setState({ rowHover: k }), leave: () => this.setState({ rowHover: null }) })
    const rc = (k) => `var(--route-${s.hue[k] + 1})`
    const wt = (k, r) => (s.scene === 'limits' ? `gusts ${gustOf(k, s.scene)}` : r.wt)
    const cond = (k, r, d = sd) => `${r.lo === r.hi ? r.lo : `${r.lo}–${r.hi}`}° · ${wt(k, r)} km/h · ${this.chipOf(k, d).line}`
    const skies = (k, d) => (rainOf(k, d).wet ? { sky: 'Cloudy', skyIcon: 'icon-cloud' } : { sky: 'Sunny spells', skyIcon: 'icon-cloud-sun' })
    const pick = s.scene === 'patchy' || (best && this.below(best)) ? { word: 'Best available', cls: 'pill plain', icon: 'icon-flag' } : { word: 'Best pick', cls: 'pill', icon: 'icon-sparkles' }
    // The first load, once the routes are in and the forecast isn't: names and colours, no scores.
    const row = (k) => {
      const r = on(k, sd)
      if (wait) return { wait, s: '', c: rc(k), name: r.name, delta: '', l1: '', l2: `${r.km} km${this.climbOf(k)}`, below: '', cls: `row tap ${hov(k)}`, ...ev(k) }
      if (sc[k] == null && this.bare(k)) return { s: '–', c: rc(k), name: r.name, delta: '', l1: 'Elevation unavailable', l2: `${r.km} km`, below: '', cls: `row tap ${hov(k)}`, ...ev(k) }
      if (chk(k)) return { s: '–', c: rc(k), name: r.name, delta: '', l1: 'Checking the forecast…', l2: `${r.km} km`, below: '', cls: `row tap ${hov(k)}`, ...ev(k) }
      const v = sc[k]
      if (v == null) return { s: '–', c: rc(k), name: r.name, delta: '', l1: s.scene === 'patchy' ? 'Forecast incomplete' : needs(r), l2: `${r.km} km · ${r.climb} m climb`, below: '', cls: `row tap ${hov(k)}`, ...ev(k) }
      const b = this.below(k)
      return { s: v, gold: gold(v), c: rc(k), name: r.name, delta: (defaults && DELTA[k]) || '', l1: `${WORD[band(v)]} · ${r.dep} → ~${r.end}`, l2: `${r.km} km · ${cond(k, r)}`, below: b && `Below your minimums: ${b}`, cls: `row tap ${hov(k)}`, ...ev(k) }
    }
    const missing = s.paused ? [] : s.shortlist.filter((k) => (k !== LEITH || s.scene === 'none' || wait) && !planned(k) && !chk(k) && sc[k] == null)
    const planRows = plans.filter((x) => x !== mine && match(x.k)).map(({ k, d, v, r }) => ({ ...row(k), s: v ?? '–', gold: gold(v), delta: '', l1: `${date(d)}${v == null ? '' : ` · ${r.dep} → ~${r.end}`}`, l2: v == null ? 'No forecast for this day yet' : `${r.km} km · ${cond(k, r, d)}` }))
    const rows = [...ranked.slice(best ? 1 : 0), ...s.shortlist.filter((k) => chk(k) && !planned(k)), ...missing].filter(match).map(row)
    let bestCard = false
    const top = mine?.k ?? best
    if (top && match(top)) {
      const r = mine?.r ?? on(top, sd)
      const v = mine?.v ?? sc[top]
      const [vt, vi, vc] = verdict(v, top)
      const label = mine ? { pill: `Planned · ${date(sd)}`, pillCls: 'pill', pillIcon: 'icon-calendar-check' } : { pill: `${pick.word} · ${DAY[sd]}`, pillCls: pick.cls, pillIcon: pick.icon }
      bestCard = { ...this.chipOf(top, sd), ...skies(top, sd), ...label, gold: gold(v, true), name: r.name, dep: `${r.dep} → ~${r.end}`, facts: `↔ ${r.km} km · ${r.climb} m climb`, s: v, c: rc(top), word: WORD[band(v)], temp: `${r.lo}–${r.hi}°`, wind: `${wt(top, r)} km/h`, verdict: this.below(top) ? `${vt}: ${this.below(top)}` : vt, vicon: vi, vcls: `verdict ${vc}`, cls: `card tap ${hov(top)}`, ...ev(top) }
    }
    const plain = (k, facts) => ({ name: R[k].name, facts, cls: `row tap ${hov(k)}`, ...ev(k) })
    const lib = s.library.filter(match).map((k) => ({ ...plain(k, `${R[k].km} km · ${R[k].climb} m · ${R[k].unp}% unpaved`), cls: `row tap lib ${hov(k)}`, src: R[k].src ? 'cycle.travel' : 'GPX upload', add: (e) => this.addLib(k, e) }))
    const days = DAY.map((d, i) => {
      const vs = Object.values(this.scoresFor(i))
      const t = s.paused || !vs.length ? null : Math.max(...vs)
      const gap = s.scene === 'none' || (s.scene === 'patchy' && i > 4)
      const dots = plans.filter((x) => x.d === i)
      return { d, dots: dots.length > 0 && dots.map((x) => rc(x.k)), label: `${LONG[i]}${t == null ? '' : `, ${t}`}${dots.map((x) => `, ${R[x.k].name} planned`).join('')}`, s: t ?? (gap ? '–' : ''), scls: `day-s ${gold(t)}`, h: t != null ? Math.round(t * 0.26) : 3, sel: i === s.day && t != null, rain: this.off(i) && !gap && !wait, cls: i === s.day && t != null ? 'sel' : t == null ? 'off' : '', go: () => this.setDay(i) }
    })
    const glance = s.glance.map((k) => {
      const x = planned(k)
      const r = x?.r ?? on(k, sd)
      const v = x ? x.v : sc[k]
      if (v == null || chk(k)) return { name: r.name, scored: false, plain: true, sub: `${r.km} km${this.climbOf(k)}`, note: wait ? 'Checking the forecast…' : this.bare(k) ? 'Elevation unavailable' : k === LEITH ? "Doesn't fit your window" : s.scene === 'none' ? 'Doesn’t fit your window' : s.scene === 'patchy' && PATCHY.includes(k) ? 'Forecast incomplete' : s.library.includes(k) ? 'Add to shortlist to score it' : 'Checking the forecast…' }
      const [vt, vi, vc] = verdict(v, k)
      return { ...this.chipOf(k, x?.d ?? sd), gold: gold(v), name: r.name, scored: true, plain: false, s: v, c: rc(k), word: WORD[band(v)], sub: `${x ? 'Planned · ' : ''}${DAY[x?.d ?? sd]} · ${r.dep} → ~${r.end}${x ? '' : ` · ${r.km} km`}`, temp: `${r.lo}–${r.hi}°`, wind: `${wt(k, r)} km/h`, verdict: vt, vicon: vi, vcls: `verdict ${vc}` }
    })

    let d = false
    if (s.sel) {
      const k = s.sel
      const inList = s.shortlist.includes(k)
      const { d: sd, w: win } = this.looking(k)
      const ready = inList && !s.paused && !wait && !chk(k)
      const starts = ready ? this.starts(k, sd, win) : []
      const v = starts[0]?.v
      const scored = v != null
      // ponytail: every panel below reads R[k], so it holds this start's times and weather while they're made.
      const was = R[k]
      if (scored) R[k] = on(k, sd, starts[0].t)
      const r = R[k]
      const usual = win.m === 'usual'
      const plan = s.plans[k]
      const same = plan && plan.d === sd && winText(plan.w) === winText(win)
      const b = scored ? band(v) : 'none'
      const [vt, vi, vc] = scored ? verdict(v, k) : []
      const rain = scored && rainOf(k, sd)
      const road = scored && s.dry && roadsOf(k)
      const g = gustOf(k, s.scene)
      const under = s.ideal[0] - r.lo
      const tnote = `Starts at ${r.lo}°, ${under > 0 ? `${under === 1 ? 'a degree' : `${under} degrees`} under your ideal range` : 'inside your ideal range'}.`
      const t0 = r.dep ? mins(r.dep) : 0
      const tiles = starts.slice(0, 4).map((x, i) => ({ t: hhmm(x.t), s: x.v, gold: gold(x.v), sel: !i, cls: i ? 'dtile' : 'dtile sel' }))
      // This ride's own best on each day, inside its window.
      const week = DAY.map((n, i) => {
        const x = ready ? this.starts(k, i, win)[0]?.v : null
        const wet = T[i] == null
        return { d: n, label: `${LONG[i]}${x == null ? '' : `, ${x}`}${plan?.d === i ? ', planned' : ''}`, s: x ?? (wet ? '' : '–'), rain: wet, scls: `day-s ${gold(x)}`, h: x == null ? 3 : Math.round(x * 0.26), sel: i === sd, dot: plan?.d === i && rc(k), none: x == null, cls: `day${i === sd ? ' sel' : ''}${x == null ? ' off' : ''}`, go: () => x != null && this.setState({ rd: i }) }
      })
      // The factors the API returns (docs/api.md best.factors), in the iOS app's words.
      const drop = scored ? v - 92 : 0
      const factors = !scored ? [] : [
        ['Rain', 100 - Math.round(rain.most * 0.6) + (rain.most < 20 ? Math.round(rain.most * 0.6) : 0), `${rain.wet ? `${rain.headline}.` : rain.most < 20 ? 'Dry throughout.' : 'Rain is unlikely.'} The highest hourly chance of rain is ${rain.most}%.`],
        ['Distance', r.km < 20 ? 100 - Math.round((20 - r.km) * 3) : r.km > 60 ? 100 - Math.round((r.km - 60) * 3) : 100, `${r.km} km, ${r.km < 20 ? 'under' : r.km > 60 ? 'over' : 'inside'} your 20–60 km range.`],
        ['Temperature', clamp(100 - 8 * Math.max(0, s.ideal[0] - r.lo) + drop * 0.5, 5), `${r.lo === r.hi ? r.lo : `${r.lo}–${r.hi}`}° along the way. Your ideal range is ${s.ideal[0]}–${s.ideal[1]}°.`],
        ['Sunshine', clamp((rain.wet ? 34 : 88) + drop * 0.3, 5), `Sunny or sunny spells for ${rain.wet ? 10 : 85}% of the distance.`],
        ['Wind', clamp(86 + drop * 1.2, 8), `Tailwind for 46% of the distance. Gusts peak at ${g} km/h${s.gustMax == null ? '' : `, ${g > s.gustMax ? 'over' : 'within'} your ${s.gustMax} km/h limit`}.`],
      ].map(([name, x, text]) => ({ name, v: Math.round(x), text })).sort((a, b) => b.v - a.v)
      const u = scored ? {}
        : s.paused ? { uIcon: 'icon-circle-pause', uTitle: 'Ride On is paused', uText: 'Resume to see forecasts and scores again.', btn: 'Resume', btnGo: this.resume }
        : this.bare(k) ? { uIcon: 'icon-mountain', uTitle: 'Elevation unavailable', uText: 'We need elevation data to assess your climbing preference. With No Preference, this route is scored on its weather.', btn: 'Change Climbing Preference', btnGo: this.openPrefs }
        : ready && this.scoreOn(k, sd) != null ? { uIcon: 'icon-clock', uTitle: "Doesn't fit your window", uText: `${needs(r)}. ${usual ? 'Your usual window is 09:00–14:00.' : `This ride's window is ${winText(win)}.`}`, btn: 'Try Any Daylight', btnGo: () => this.setWin({ m: 'day' }) }
        : inList && s.scene === 'none' ? { uIcon: 'icon-clock', uTitle: "Doesn't fit your window", uText: `${needs(r)}. Your window is 18:00–20:00, and rides finish in daylight.`, btn: '' }
        : inList && s.scene === 'patchy' && PATCHY.includes(k) ? { uIcon: 'icon-cloud-off', uTitle: 'Forecast incomplete', uText: "Part of this ride isn't forecast yet, so it has no score.", btn: '' }
        : !inList ? { uIcon: 'icon-route', uTitle: 'Not on your shortlist', uText: 'Add it to your shortlist to score it for the next 7 days.', btn: 'Add to Shortlist', btnGo: () => this.addLib(k) }
        : { uIcon: 'icon-loader-circle spin', uTitle: 'Checking the forecast…', uText: 'The score arrives in a moment.', btn: '' }
      d = {
        ...u,
        name: r.name,
        // Only a scored ride has a departure to show, or to put in a calendar.
        dep: scored ? `${date(sd)}, ${r.dep} → ~${r.end}` : '',
        facts: `↔ ${r.km} km${this.climbOf(k)} · ${r.unp}% unpaved`,
        ...(same ? { pill: 'Planned', pillCls: 'pill', pillIcon: 'icon-calendar-check' } : { pill: scored && !plan && k === best && sd === s.shownDay && usual ? pick.word : '', pillCls: pick.cls, pillIcon: pick.icon }),
        scored,
        unscored: !scored,
        s: v,
        word: WORD[b],
        verdict: vt,
        vicon: vi,
        vcls: `verdict ${vc}`,
        sub: k === RIPLEY ? (defaults && !sd && usual ? '▲ 3 since 07:00 · last ridden 12 Oct' : 'Last ridden 12 Oct') : defaults && !sd && usual && DELTA[k] ? `${DELTA[k]} since 07:00` : '',
        ring: scored && this.ring(v, rc(k)),
        notes: [
          ...(this.below(k) ? [{ i: 'icon-triangle-alert', t: `Goes past your limits: ${this.below(k)}.` }] : []),
          { i: 'icon-thermometer', t: tnote },
          { i: 'icon-wind', t: `Headwind for ${Math.round(0.28 * r.km)} km on the way out.` },
          ...(road && road.water && !rain.wet ? [{ i: 'icon-waves', t: `${road.headline}.` }] : []),
        ],
        temp: scored && this.temp(k),
        sky: scored && this.sky(k, sd),
        rain: rain && { ...rain, title: s.dry ? 'Rain and Roads' : 'Rain on the Ride' },
        road,
        why: `Each factor is weighted by your preferences.${road && road.water && !rain.wet ? ' Surface water also lowers this score.' : ''}`,
        tiles,
        when: ready && DAY.some((_, i) => this.scoreOn(k, i) != null),
        week,
        timeText: winText(win),
        timeOpen: s.timeOpen,
        timeGo: () => this.setState({ timeOpen: !s.timeOpen }),
        wins: [['usual', 'Usual'], ['day', 'Any daylight'], ['own', 'Own times']].map(([m, t]) => ({ t, on: win.m === m, cls: win.m === m ? 'on' : '', go: () => (m === 'own' ? this.stepWin(0, 0) : this.setWin({ m })) })),
        own: win.m === 'own',
        from: hhmm(winOf(win)[0]),
        to: hhmm(winOf(win)[1]),
        fromDown: () => this.stepWin(0, -30),
        fromUp: () => this.stepWin(0, 30),
        toDown: () => this.stepWin(1, -30),
        toUp: () => this.stepWin(1, 30),
        planned: plan ? `Planned for ${date(plan.d)}` : '',
        planBtn: !scored || same ? '' : !plan ? `Plan for ${date(sd)}` : plan.d === sd ? 'Update Plan' : `Move Plan to ${date(sd)}`,
        fc: scored && this.forecast(k, sd),
        t0: r.dep,
        t1: `~${r.end}`,
        w: r.w,
        gust: `Gusts up to ${g} km/h around ${hhmm(t0 + 120)}`,
        windCls: `switch${s.wind ? ' on' : ''}`,
        wind: s.wind,
        factors,
        profile: this.profile(k, scored, s.scrub),
        hasProf: scored || !this.bare(k),
        hills: !this.bare(k),
        hint: this.bare(k) ? "Elevation isn't available for this route, so its hills aren't shown." : `${isPhone ? 'Drag' : 'Move'} along the profile to find a point on the map.`,
        hintCls: `sub${s.scrub == null ? '' : ' off'}`,
        read: s.scrub == null ? '' : this.spot(k, s.scrub, scored),
        cal: `${DAY[sd]} ${r.dep}–${r.end}`,
        src: !!r.src,
        inList,
        del: () => this.askDelete([k]),
      }
      R[k] = was
    }
    const routes = [...s.shortlist, ...s.library].sort((a, b) => R[a].name.localeCompare(R[b].name))
    const ask = s.ask && {
      title: s.ask.length > 1 ? `Delete ${s.ask.length} routes?` : `Delete ${R[s.ask[0]].name}?`,
      text: [
        `This removes ${s.ask.length > 1 ? 'them' : 'it'} from Ride On on all your devices, and you can't undo it.`,
        s.ask.some((k) => s.plans[k]) && (s.ask.length > 1 ? 'Any plans for them go too.' : `Its plan for ${date(s.plans[s.ask[0]].d)} goes too.`),
        s.ask.some((k) => R[k].src) && (s.ask.length > 1 ? 'Routes from cycle.travel stay there, so you can add them again.' : 'It stays on cycle.travel, so you can add it again.'),
      ].filter(Boolean).join(' '),
    }

    const [ilo, ihi] = s.ideal
    const sw = (on) => `switch${on ? ' on' : ''}`
    const cold = s.monthly ? s.byMonth[s.month] : s.cold
    const deg = (v) => (v == null ? 'None' : `${v}°`)
    const inPrefs = s.view === 'prefs'
    const p = (t) => ((t - 6) / 14) * 100
    const n = this.step()
    // What stands in for home before there's anything to show, or once the session has ended.
    const gate = s.view !== 'home' || s.paused ? '' : wait && s.load === 1 ? 'load' : s.scene === 'failed' || s.scene === 'out' ? s.scene : ''
    const fit = gate === 'failed' || gate === 'out' ? 'fit ' : ''
    return {
      frameCls: `frame live ${s.mode} theme-light`,
      isPhone,
      isDesk: !isPhone,
      theme,
      asideCls: isPhone ? `sheet glass ${fit}${s.detent === 'large' ? 'large' : ''} ${s.pop || s.ask ? 'gone' : ''} ${theme}` : `panel glass ${fit}${theme}`,
      isHome: s.view === 'home' && !s.paused && !gate,
      isLoad: gate === 'load',
      isFailed: gate === 'failed',
      isOut: gate === 'out',
      grabs: isPhone && gate !== 'out',
      showCtl: s.scene !== 'out',
      wait: wait && !s.paused,
      fresh: !wait,
      climbText: s.climb,
      climbGo: this.climbGo,
      loadAgain: this.loadAgain,
      signIn: this.signIn,
      isPausedHome: s.view === 'home' && s.paused,
      isDetail: s.view === 'detail' && !!d,
      isPrefs: s.view === 'prefs',
      isIdeal: s.view === 'ideal',
      isWind: s.view === 'wind',
      isEdit: s.view === 'edit',
      openEdit: this.openEdit,
      editCount: `${routes.length} routes`,
      editRows: routes.filter(match).map((k) => {
        const ticked = s.ticked.includes(k)
        return { name: R[k].name, facts: `${R[k].km} km · ${R[k].climb} m climb`, where: s.plans[k] ? `Planned for ${date(s.plans[k].d)}` : s.shortlist.includes(k) ? 'On your shortlist' : R[k].src ? 'cycle.travel' : 'GPX upload', ticked, tcls: `radio${ticked ? ' on del' : ''}`, cls: `row tap pick ${hov(k)}`, ...ev(k), go: () => this.tick(k) }
      }),
      delText: s.ticked.length ? `Delete ${s.ticked.length} Route${s.ticked.length > 1 ? 's' : ''}` : 'Choose routes to delete',
      noTicks: !s.ticked.length,
      delCls: `btn${s.ticked.length ? ' del' : ''}`,
      askTicked: () => s.ticked.length && this.askDelete(s.ticked),
      ask,
      cancelAsk: () => this.setState({ ask: null }),
      deleteNow: this.deleteNow,
      planIt: this.planIt,
      unplan: this.unplan,
      planRows,
      hasPlans: planRows.length > 0,
      dirCls: `view v-${s.dir}`,
      phCls: `panel-h${s.scrolled ? ' scrolled' : ''}`,
      psCls: `panel-s${s.stale ? ' stale' : ''}`,
      showDays: !s.paused && s.view !== 'detail' && s.view !== 'edit' && s.scene !== 'failed' && s.scene !== 'out' && !(isPhone && (s.detent === 'large' || s.pop || s.ask)),
      days,
      pill: s.checking.length > 1 || (wait && !s.paused),
      pillText: wait && s.load === 1 ? 'Loading your routes…' : 'Checking the forecast…',
      showGlance: glance.length > 0 && !isPhone,
      glance,
      glanceDemo: s.glanceDemo,
      dayName: DAY[sd],
      best: bestCard,
      scene: s.scene,
      offline: s.scene === 'offline',
      patchy: s.scene === 'patchy',
      limits: s.scene === 'limits' || (ranked.length > 1 && ranked.every((k) => this.below(k))),
      nowindow: s.scene === 'none',
      // The API's next windows (POST /recommendations/next-windows), in its order, `recommendedKind` outlined. Only
      // the daylight search can help here: the others repeat the window nothing fits.
      windows: [{ name: 'Best in the next 6 days', score: '81', when: 'Any daylight, Sun 25 – Fri 30 Oct', ride: 'Windsor Great Park, Sun 25 Oct 11:00 · 11–13° dry', cls: 'nw-c first', go: () => this.setScene({ target: { value: 'ok' } }) }],
      leave: s.scene === 'none' ? '18:00' : '09:00',
      backBy: s.scene === 'none' ? '20:00' : '14:00',
      dry: s.dry,
      dryCls: sw(s.dry),
      adaptive: s.adaptive,
      adaptiveCls: sw(s.adaptive),
      monthly: s.monthly,
      monthlyCls: sw(s.monthly),
      coldText: inPrefs ? `${deg(this.coldNow())}${s.monthly ? ' in Oct' : ''}` : s.monthly ? `${MONTHS[s.month].slice(0, 3)} ${deg(cold)}` : deg(cold),
      hotText: deg(s.hot),
      colder: () => this.stepCold(-1),
      warmer: () => this.stepCold(1),
      hotDown: () => this.setState({ hot: this.step1(s.hot, -1, 15, 40, 1) }),
      hotUp: () => this.setState({ hot: this.step1(s.hot, 1, 15, 40, 1) }),
      months: s.byMonth.map((v, i) => ({ n: MONTHS[i][0], v: v == null ? '–' : `${v}°`, label: `${MONTHS[i]}, ${v == null ? 'no limit' : `${v} degrees`}`, h: v == null ? 3 : 8 + (v + 10) * 1.8, on: i === s.month, cls: `month${i === s.month ? ' on' : ''}`, go: () => this.setState({ month: i }) })),
      windText: `${s.head} km/h`,
      gustText: s.gustMax == null ? 'None' : `${s.gustMax} km/h`,
      dial: s.view === 'wind' && this.dial(),
      calm: !s.tail,
      tail: s.tail,
      calmCls: s.tail ? '' : 'on',
      tailCls: s.tail ? 'on' : '',
      setCalm: () => this.setState({ tail: false }),
      setTail: () => {
        this.setState({ tail: true })
        this.mark(9)
      },
      idealWindNote: s.tail ? "Rides with the wind behind you rank higher, even when it's breezier." : "Rides with the least wind rank highest. A tailwind doesn't earn extra points.",
      ...Object.fromEntries([['head', 5, 40], ['cross', 5, 40], ['gustMax', 20, 80]].flatMap(([k, min, max]) => {
        const v = s[k] ?? max
        return [[k, v], [`${k}Text`, s[k] == null ? 'None' : `${s[k]} km/h`], [`${k}Pct`, (((v - min) / (max - min)) * 100).toFixed(1)], [`${k}Set`, (e) => this.setLimit(k, k === 'gustMax' && +e.target.value >= max ? null : +e.target.value)]]
      })),
      windFits: this.rank(Object.keys(all), all).slice(0, 7).map((k) => {
        const g = gustOf(k, s.scene)
        const past = s.gustMax != null && g > s.gustMax
        const over = past ? g - s.gustMax : Math.max(0, R[k].w - s.head)
        return { name: R[k].name, sub: past ? `Gusts ${g} km/h` : `${R[k].w} km/h · gusts ${g} km/h`, v: over ? `${over} over` : 'In range', cls: over ? 'pv' : 'pv ok' }
      }),
      rows,
      hasRows: rows.length > 0 && !s.paused,
      slCount: `${s.shortlist.length} of 12`,
      leith: s.scene !== 'none' && !wait && s.shortlist.includes(LEITH) && !planned(LEITH) && match(LEITH) && { cls: `row tap ${hov(LEITH)}`, c: rc(LEITH), ...ev(LEITH) },
      lib,
      hasLib: lib.length > 0 || (!q && routes.length > 0),
      libSome: lib.length > 0,
      libNone: !lib.length,
      libCount: `${s.library.length} route${s.library.length === 1 ? '' : 's'}`,
      alpha: [...s.shortlist].sort((a, b) => R[a].name.localeCompare(R[b].name)).filter(match).map((k) => plain(k, `${R[k].km} km`)),
      libPlain: s.library.filter(match).map((k) => plain(k, `${R[k].km} km · ${R[k].climb} m · ${R[k].unp}% unpaved`)),
      slPlain: `${s.shortlist.length} routes`,
      d,
      q: s.q,
      onQ: (e) => this.setState({ q: e.target.value }),
      idealText: `${ilo}–${ihi}°`,
      ia: tpos(ilo).toFixed(1),
      ib: tpos(ihi).toFixed(1),
      fits: Object.keys(all).sort((a, b) => all[b] - all[a]).slice(0, 7).map((k) => {
        const r = R[k]
        const under = ilo - r.lo
        const over = r.hi - ihi
        return { name: r.short, il: clamp(p(ilo)).toFixed(1), ir: clamp(100 - p(ihi)).toFixed(1), sl: p(r.lo).toFixed(1), sr: (100 - p(r.hi)).toFixed(1), bg: `linear-gradient(90deg, ${ramp(r.lo)}, ${ramp(r.hi)})`, v: under > 0 ? `${under}° under` : over > 0 ? `${over}° over` : 'In range', cls: under > 0 || over > 0 ? 'pv' : 'pv ok' }
      }),
      fitsNote: `${LONG[sd]}'s forecast for each route, start to finish.`,
      paused: s.paused,
      pauseCls: sw(s.paused),
      pauseOpts: PAUSE.map(([t], i) => ({ t, on: i === s.pauseFor, cls: i === s.pauseFor ? 'on' : '', go: () => this.setState({ pauseFor: i }) })),
      pauseTitle: `Ride On is paused ${PAUSE[s.pauseFor][1]}`.trim(),
      pauseSub: `No forecasts, scores or alerts until ${PAUSE[s.pauseFor][1] ? 'then' : 'you resume'}. Your routes stay here to browse.`,
      pop: s.pop,
      popAdd: s.pop ? R[s.pop.add].name : '',
      popRows: !s.pop ? [] : this.byScore(s.shortlist).map((k) => {
        const on = k === s.pop.out
        const v = sc[k]
        return { name: R[k].name, on, cls: on ? 'pop-r on' : 'pop-r', rcls: on ? 'radio on' : 'radio', scored: v != null, nofit: v == null, s: v, gold: gold(v), c: rc(k), go: () => this.setState({ pop: { ...s.pop, out: k } }) }
      }),
      toast: s.toast,
      stepText: n > N ? `All ${N} steps done` : `Step ${n} of ${N}`,
      stepLabel: STEPS[n - 1] || "That's the happy path. Restart to run it again, or switch to Mobile.",
      dots: STEPS.map((_, i) => (i + 1 === n ? 'cur' : s.done[i + 1] || (i === 0 && n > 1) || (i === 1 && isPhone) ? 'done' : '')),
      canDo: n <= N,
      deskCls: isPhone ? '' : 'on',
      phoneCls: isPhone ? 'on' : '',
      toDesk: () => this.setState({ mode: 'desk', detent: 'medium', glance: [] }),
      toPhone: () => this.setState({ mode: 'phone', detent: 'medium', glance: [] }),
      toggleTheme: () => this.setState({ theme: s.theme === 'dark' ? 'light' : 'dark' }),
      toggleWind: () => {
        this.setState({ wind: !s.wind })
        if (!s.wind) this.mark(5)
      },
      cancelPop: () => this.setState({ pop: null }),
      ...Object.fromEntries(['goHome', 'openPrefs', 'openIdeal', 'openWind', 'dryGo', 'adaptiveGo', 'monthlyGo', 'dialDown', 'dialMove', 'dialUp', 'setScene', 'retry', 'backToPrefs', 'swap', 'remove', 'undo', 'togglePause', 'resume', 'rangeDown', 'rangeMove', 'rangeUp', 'onProf', 'offProf', 'onScroll', 'grabDown', 'grabUp', 'restart', 'doIt'].map((f) => [f, this[f]])),
    }
  }
}
