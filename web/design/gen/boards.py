# The static boards: Screens.dc.html, States.dc.html and Plans.dc.html. Each one is the prototype in a given state, copied
# out as plain markup, so the boards can't drift from it. Needs Playwright and Chrome:
#   python3 gen/boards.py
# UNPKG=<node_modules> serves React and the icon font from disk when unpkg.com isn't reachable.
import mimetypes, os, pathlib, re
from playwright.sync_api import sync_playwright
up = pathlib.Path(__file__).resolve().parent.parent / 'up'
RIPLEY = '6b8b1863'

def serve(route):
    url = route.request.url.split('?')[0]
    path = None
    if url.startswith('http://design.local/'):
        path = up / url.removeprefix('http://design.local/').replace('%20', ' ')
    elif os.environ.get('UNPKG') and (m := re.match(r'https://unpkg\.com/([^@/]+)@[^/]+/(.*)', url)):
        path = pathlib.Path(os.environ['UNPKG']) / m[1] / m[2]
    if path and path.is_file():
        return route.fulfill(body=path.read_bytes(), content_type=mimetypes.guess_type(path)[0] or 'text/plain', headers={'access-control-allow-origin': '*'})
    route.continue_() if not path else route.fulfill(status=404, body='')

# The frame's markup without the map, React's text wrappers and anything that only matters live.
GRAB = r"""(only) => {
  const f = document.querySelector(only || '.proto .frame').cloneNode(true)
  for (const e of f.querySelectorAll('.map, .guide')) e.remove()
  for (const e of f.querySelectorAll('.sc-interp')) e.replaceWith(...e.childNodes)
  for (const e of f.querySelectorAll('.view')) e.className = 'view'
  for (const e of [f, ...f.querySelectorAll('*')]) for (const a of [...e.attributes]) if (/^(data-|on)/.test(a.name) || (a.name === 'style' && !a.value) || (a.name === 'class' && !a.value.trim())) e.removeAttribute(a.name)
  for (const e of f.querySelectorAll('[class]')) e.className.baseVal === undefined && (e.className = e.className.trim().replace(/\s+/g, ' '))
  const w = document.createTreeWalker(f, NodeFilter.SHOW_COMMENT); const cs = []
  while (w.nextNode()) cs.push(w.currentNode)
  cs.forEach((c) => c.remove())
  f.normalize()
  return only ? f.outerHTML : f.innerHTML
}"""
def tidy(s):
    s = re.sub(r'<(br|hr|img|input)\b([^>]*?)\s*/?>', r'<\1\2 />', s)
    s = re.sub(r'\n\s*\n+', '\n', s)
    # A line per block, so the file reads and diffs.
    return re.sub(r'(?<!\n)(<(?:div class="(?:card|section-h|row|frow|prow|dt|list|banner|nw|months|footer|panel-[hs]|daystrip|controls|pop)\b|li\b|aside|button class="(?:day|act|nw-c|prow|month)))', r'\n\1', s).strip()

class Proto:
    def __init__(self, pw):
        self.b = pw.chromium.launch(channel='chrome')
        self.pg = self.b.new_page(viewport={'width': 1440, 'height': 900})
        self.pg.route('**/*', serve)
        self.pg.goto('http://design.local/Prototype.dc.html')
        self.pg.wait_for_selector('.proto .panel-s')
        self.pg.evaluate("() => { window.L = document.querySelector('.proto [data-live]')._logic; window.S0 = { ...L.state } }")
    def grab(self, only=None, **state):
        self.pg.evaluate('(s) => L.setState({ ...S0, ...s })', state)
        self.pg.wait_for_timeout(300)
        return tidy(self.pg.evaluate(GRAB, only))

def opt(id, label, width, body, attrs=''):
    return f'<div class="dv-opt" id="{id}"{attrs}><div class="dv-olabel"><a class="dv-oid" href="#{id}">{id}</a>{label}</div><div class="dv-card" style="width: {width}px">\n{body}\n</div></div>'
def frame(kind, label, body, map_attrs=None, pad='72 40 140 416'):
    m = f'<div class="map" {map_attrs} data-pad="{pad}"></div>\n' if map_attrs else ''
    return f'<div class="frame {kind} still theme-light" data-screen-label="{label}">\n{m}{body}\n</div>'
HOME, PICKED = 'data-map="home"', f'data-map="detail" data-selected="{RIPLEY}"'
PHONE = '112 28 596 28'
def section(n, title, opts):
    body = '\n'.join(opts)
    return f'<section class="dv-turn" id="t{n}">\n<div class="dv-thd"><a class="dv-tid" href="#t{n}">{n}</a><span class="dv-tname">{title}</span></div>\n<div class="dv-opts">\n{body}\n</div>\n</section>'
aside = lambda s: s[s.index('<aside'):s.index('</aside>') + 8]
def page(title, sections):
    script = """class Component extends DCLogic {
  componentDidMount() {
    const go = () => (window.RideOnMap ? window.RideOnMap.mountAll() : setTimeout(go, 50)); go();
    // Refraction everywhere but the data-frost frames, which show what Safari and Firefox get.
    const lens = () => (window.RideOnGlass ? document.querySelectorAll('.dv-opt:not([data-frost])').forEach((o) => window.RideOnGlass.refractAll(o)) : setTimeout(lens, 50));
    document.fonts.ready.then(lens);
  }
  renderVals() { return {}; }
}"""
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><script src="./support.js"></script></head><body><x-dc><helmet data-dc-atomics><meta name="design_doc_mode" content="canvas" /><title>{title}</title><link rel="stylesheet" href="https://unpkg.com/lucide-static@0.469.0/font/lucide.css" /><link rel="stylesheet" href="./ride-on.css" /><link rel="stylesheet" href="./proto.css" /><script src="./map/routes.js"></script><script src="./map/cyclemap.js"></script><script src="./glass.js"></script><style>body {{ margin: 0; background: #f0eee9; }}</style></helmet>
{chr(10).join(sections)}
</x-dc><script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":1440,"height":900}}}}'>{script}</script></body></html>
"""

def empty(acts):
    return f"""<div class="panel-h"><span class="ph-name">Ride On</span><button class="icon-btn" aria-label="Preferences"><i class="icon-settings"></i></button></div>
<div class="panel-s"><div class="card empty"><div class="e-icon"><i class="icon-route"></i></div><h2>Import routes from cycle.travel</h2><p>Install the extension, open a journey on cycle.travel and save it.</p><div class="e-acts">{acts}</div><div class="sub">Saved routes show up here and on the map straight away.</div></div></div>"""

with sync_playwright() as pw:
    P = Proto(pw)
    g = P.grab
    detail = dict(view='detail', sel=RIPLEY)
    ph = dict(mode='phone')
    home, phone = g(), g(**ph)
    # 1d: the day strip docked in the sheet's header, so it's plain (glass never sits on glass).
    i, j = phone.index('<div class="daystrip'), phone.index('<aside')
    strip = phone[i:j]
    docked = (phone[:i] + phone[j:]).replace('<div class="grabber"></div></div>', '<div class="grabber"></div></div>\n' + strip.replace('daystrip glass', 'daystrip'), 1)
    hover = g(hover=['c93c3293'], glance=['c93c3293'], glanceDemo=True)
    wind = g(**detail, wind=True, scrub=0.62)
    a, b = wind.index('<div class="dt">'), wind.index('<div class="alcard">')
    pin = ' · '.join(re.search(r'</div><b>([^<]+)</b>', wind)[1].split(' · ')[:2])
    wind = (wind[:a] + wind[b:]).replace('<div class="panel-h">', '<div class="panel-h scrolled">', 1)
    rains = [('2f', 'Dry, and the switch is off', {}), ('2g', 'Dry, with surface water for the first 20 km', dict(dry=True)), ('2h', 'Mostly dry roads', dict(sel='1eaf3c4f', dry=True)), ('2i', 'Rain expected on the ride', dict(dry=True, day=2, shownDay=2))]
    screens = [
        section(1, 'Home: best pick, shortlist and library on the cycle map (Sat 24 Oct)', [
            opt('1a', 'Desktop, light, with Liquid Glass refraction (Chrome and Edge). A score of 90 or more is Satin gold; the line under it is the route’s colour', 1440, frame('desk', '1a Home, desktop light', home, HOME)),
            opt('1b', 'Desktop, Dark Mode panel (map, controls and day strip held light)', 1440, frame('desk', '1b Home, desktop dark panel', g(theme='dark'), HOME)),
            opt('1c', 'Mobile, sheet at the medium detent', 393, frame('phone', '1c Home, mobile', phone, HOME, PHONE)),
            opt('1d', 'Mobile alternative: day strip docked in the sheet, more map', 393, frame('phone', '1d Home, mobile, docked day strip', docked, HOME, '112 28 510 28')),
            opt('1e', 'Panel, full length (what scrolls under the fade)', 404, frame('tall', '1e Panel, full length', aside(home))),
            opt('1f', 'Frosted fallback: Safari (so every iPhone browser) and Firefox. Same layout, frost instead of refraction', 1440, frame('desk', '1f Home, desktop light, frosted', home, HOME), ' data-frost=""'),
        ]),
        section(2, 'Route detail: hover, select, scroll (Ripley café loop, Sat 24 Oct)', [
            opt('2a', 'Hover: the glance card 16px from the cursor; the line thickens and its row lights up', 1440, frame('desk', '2a Home, desktop, glance card', hover, 'data-map="home" data-hover="c93c3293@0.42"')),
            opt('2b', 'Selected: the detail pushes into the panel; other lines step back, the route gets its start marker', 1440, frame('desk', '2b Detail, desktop', g(**detail), PICKED)),
            opt('2c', 'Along the Route: moving along the profile puts a pin on the map. The wind view is on too; its switch is further down, in Wind on the Ride', 1440, frame('desk', '2c Detail, desktop, wind view and scrub', wind, f'{PICKED} data-wind="c:0-5,h:5-19,c:19-27,t:27-49.6" data-scrub="31" data-pin="{pin}"')),
            opt('2d', 'Mobile: the detail in the sheet at the medium detent. The day strip steps aside; the ride has its own days further down', 393, frame('phone', '2d Detail, mobile', g(**detail, **ph), PICKED, PHONE)),
            opt('2e', 'Detail, full length: every section, with Prefer Dry Roads on', 404, frame('tall', '2e Detail, full length', aside(g(**detail, dry=True)))),
            *[opt(id, label, 404, frame('tall solo', f'{id} {label}', '<div class="panel glass"><div class="panel-s">' + g('.rcard', **{**detail, **s}) + '</div></div>')) for id, label, s in rains],
        ]),
        section(3, 'Preferences, the full shortlist, paused and empty', [
            opt('3a', 'Preferences: ⚙ pushes them into the panel, over the live map', 1440, frame('desk', '3a Preferences, desktop', g(view='prefs'), HOME)),
            opt('3b', 'Ideal Temperature: the low handle dragged from 11° to 12°. Rides re-rank as you drag, and Ripley drops to 85, so its gold goes', 1440, frame('desk', '3b Ideal Temperature, desktop', g(view='ideal', ideal=[12, 18]), HOME)),
            opt('3c', 'Preferences, full length, with Prefer Dry Roads on', 404, frame('tall', '3c Preferences, full length', aside(g(view='prefs', dry=True)))),
            opt('3h', 'Ideal Temperature, full length, with seasonal scoring and monthly limits on', 404, frame('tall', '3h Ideal Temperature, full length', aside(g(view='ideal', adaptive=True, monthly=True, byMonth=[0, 0, 2, 4, 6, 8, 10, 10, 8, 4, 2, 0])))),
            opt('3i', 'Comfortable Wind, full length: Calm', 404, frame('tall', '3i Comfortable Wind, calm', aside(g(view='wind')))),
            opt('3j', 'Comfortable Wind: Tailwind fills in the half behind you', 404, frame('tall', '3j Comfortable Wind, tailwind', aside(g(view='wind', tail=True, head=25)))),
            opt('3d', 'Adding a 13th route: pick one to swap out. The lowest scorer is chosen for you', 1440, frame('desk', '3d Swap popover, desktop', g(pop=dict(add='ce0800ee', out='bcb8871c')), HOME)),
            opt('3e', 'Paused: a quiet map, every line grey; no scores or day strip', 1440, frame('desk', '3e Paused, desktop', g(paused=True), 'data-map="paused"')),
            opt('3f', 'Empty: no routes yet, the map pulled back to Great Britain', 1440, frame('desk', '3f Empty, desktop', '<aside class="panel glass fit">\n' + empty('<button class="btn tint">Add to Chrome</button><button class="btn">Add to Safari</button>') + '\n</aside>\n<div class="osm">© OpenStreetMap</div>', 'data-map="empty"', '40 40 40 416')),
            opt('3g', 'Empty, mobile: Safari only, since Chrome on iPhone has no extensions', 393, frame('phone', '3g Empty, mobile', '<div class="statusbar">08:14<span><i class="icon-signal"></i><i class="icon-wifi"></i><i class="icon-battery-full"></i></span></div>\n<aside class="sheet glass fit"><div class="grabber"></div>\n' + empty('<button class="btn tint">Add to Safari</button>') + '\n</aside>', 'data-map="empty"', '112 28 380 28')),
        ]),
    ]
    CASES = [('patchy', 'Some forecasts are missing: rides without one keep their place but get no score'), ('limits', 'Every ride goes past a limit: the best of them still leads, marked Best available'), ('none', 'No ride fits the window: when one would, and how long each route needs'), ('offline', 'The forecast couldn’t refresh: the last results stay, with their time')]
    first = g(scene='first', load=1)
    bare = dict(scene='noele', view='detail', sel='e8d1896c')
    states = [
        section(4, 'When the forecast can’t answer', [
            *[opt(f'4{"abcd"[i]}', label, 404, frame('panelonly', f'4{"abcd"[i]} {label.split(":")[0]}', aside(g(scene=s)))) for i, (s, label) in enumerate(CASES)],
            *[opt(f'4{"efgh"[i]}', f'Mobile: {label.split(":")[0][0].lower()}{label.split(":")[0][1:]}', 393, frame('phone', f'4{"efgh"[i]} Mobile, {label.split(":")[0]}', g(scene=s, **ph), HOME, PHONE)) for i, (s, label) in enumerate(CASES)],
        ]),
        section(5, 'Mobile: settings open the sheet to its large detent, and the swap is a sheet of its own', [
            opt('5a', 'Preferences', 393, frame('phone', '5a Preferences, mobile', g(view='prefs', detent='large', **ph), HOME, PHONE)),
            opt('5b', 'Ideal Temperature', 393, frame('phone', '5b Ideal Temperature, mobile', g(view='ideal', detent='large', **ph), HOME, PHONE)),
            opt('5c', 'Comfortable Wind, Dark Mode', 393, frame('phone', '5c Comfortable Wind, mobile dark', g(view='wind', detent='large', theme='dark', **ph), HOME, PHONE)),
            opt('5d', 'Your shortlist is full', 393, frame('phone', '5d Swap sheet, mobile', re.sub(r'<aside.*?</aside>', '', g(pop=dict(add='ce0800ee', out='bcb8871c'), **ph), flags=re.S), HOME, '112 28 640 28')),
        ]),
        section(6, 'The first load, signed out, and a route with no elevation', [
            opt('6a', 'First load: the map rests on Great Britain while the routes load. Shapes hold the places of what’s coming', 1440, frame('desk', '6a First load, routes, desktop', first, 'data-map="empty"', '40 40 40 416')),
            opt('6b', 'Then the routes: the map flies to them, and the names and colours are real while the forecast is checked', 1440, frame('desk', '6b First load, forecast, desktop', g(scene='first'), HOME)),
            opt('6c', 'The routes didn’t load, and nothing is saved from last time', 1440, frame('desk', '6c First load failed, desktop', g(scene='failed'), 'data-map="empty"', '40 40 40 416')),
            opt('6d', 'Signed out: the sign-in card with one line changed. The live page’s buttons, shown without their logos', 1440, frame('desk', '6d Signed out, desktop', g(scene='out'), 'data-map="quiet"')),
            opt('6e', 'Mobile: loading the routes', 393, frame('phone', '6e First load, routes, mobile', g(scene='first', load=1, **ph), 'data-map="empty"', '112 28 510 28')),
            opt('6f', 'Mobile: checking the forecast', 393, frame('phone', '6f First load, forecast, mobile', g(scene='first', **ph), HOME, PHONE)),
            opt('6g', 'Mobile: the routes didn’t load', 393, frame('phone', '6g First load failed, mobile', g(scene='failed', **ph), 'data-map="empty"', '112 28 380 28')),
            opt('6h', 'Mobile: signed out', 393, frame('phone', '6h Signed out, mobile', g(scene='out', **ph), 'data-map="quiet"', '112 28 420 28')),
            opt('6i', 'No elevation, and Climbing is set to Flatter or Hillier: the API can’t score it, so it says why', 404, frame('panelonly', '6i No elevation, not scored', aside(g(**bare, climb='Flatter')))),
            opt('6j', 'No elevation, and no climbing preference: scored as usual. The climb is left out, and Along the Route shows the wind on its own', 404, frame('tall', '6j No elevation, scored', aside(g(**bare)))),
        ]),
    ]
    BOX, sun = '1eaf3c4f', dict(d=1, w=dict(m='usual'))
    box = dict(view='detail', sel=BOX)
    at = f'data-map="detail" data-selected="{BOX}"'
    when = lambda **s: frame('tall solo', 'When to Ride', '<div class="panel glass"><div class="panel-s">' + g('.when', **{**box, **s}) + '</div></div>')
    two = dict(view='edit', ticked=['ce0800ee', 'bcb8871c'])
    red = 'data-map="home" data-ticked="ce0800ee,bcb8871c"'
    dialog = lambda s: re.sub(r'<aside.*?</aside>', '', s, flags=re.S)
    plans = [
        section(7, 'Plan a ride for a day: Box Hill via Leatherhead, on Sunday', [
            opt('7a', 'Open a ride: When to Ride has that ride’s own score for each day. Choose Sunday and the whole page shows Sunday', 1440, frame('desk', '7a When to Ride, desktop', g(**box, rd=1), at)),
            opt('7b', 'Planned: it takes the top card on its day, with that day’s weather', 1440, frame('desk', '7b Planned, on its day', g(plans={BOX: sun}, day=1, shownDay=1), HOME)),
            opt('7c', 'On any other day it waits under Planned, still showing Sunday. A dot in its colour marks the day', 1440, frame('desk', '7c Planned, on another day', g(plans={BOX: sun}), HOME)),
            opt('7d', 'Before it’s planned', 404, when(rd=1)),
            opt('7e', 'Its own window, when the usual one doesn’t suit', 404, when(rd=1, rw=dict(m='own', a=600, b=900), timeOpen=True)),
            opt('7f', 'Planned', 404, when(plans={BOX: sun})),
            opt('7g', 'Planned, and looking at another day', 404, when(plans={BOX: sun}, rd=0)),
            opt('7h', 'A ride too long for the usual window can use any daylight', 404, frame('panelonly', '7h Doesn’t fit', aside(g(view='detail', sel='a93550f3')))),
            opt('7i', 'Mobile: a ride’s days', 393, frame('phone', '7i When to Ride, mobile', re.sub(r'<div class="dt">.*?(?=<div class="when">)', '', g(**box, rd=1, detent='large', **ph), flags=re.S), at, PHONE)),
            opt('7j', 'Mobile: planned', 393, frame('phone', '7j Planned, mobile', g(plans={BOX: sun}, day=1, shownDay=1, **ph), HOME, PHONE)),
            opt('7k', 'Mobile, Dark Mode: on another day', 393, frame('phone', '7k Planned, mobile dark', g(plans={BOX: sun}, theme='dark', **ph), HOME, PHONE)),
        ]),
        section(8, 'Delete routes from the library', [
            opt('8a', 'Library, Edit: every route in one list. Ticked ones turn red on the map, and clicking a line ticks it too', 1440, frame('desk', '8a Edit Library, desktop', g(**two), red)),
            opt('8b', 'It asks first, because there’s no undo', 1440, frame('desk', '8b Delete, desktop', g(**two, ask=two['ticked']), red)),
            opt('8c', 'One route: Delete Route, at the end of its page', 404, frame('tall solo', '8c Delete Route', '<div class="panel glass"><div class="panel-s">' + g('.acts', **box) + '</div></div>')),
            opt('8d', 'Mobile: Edit Library', 393, frame('phone', '8d Edit Library, mobile', g(**two, detent='large', **ph), red, PHONE)),
            opt('8e', 'Mobile: asking about one planned route', 393, frame('phone', '8e Delete, mobile', dialog(g(**box, plans={BOX: sun}, ask=[BOX], **ph)), at, '112 28 300 28')),
        ]),
    ]
    P.b.close()

for name, title, secs in (('Screens', 'Ride On Web: screens', screens), ('States', 'Ride On Web: states', states), ('Plans', 'Ride On Web: plan and delete', plans)):
    html = page(title, secs)
    assert '{{' not in html
    (up / f'{name}.dc.html').write_text(html)
    print(name, len(html.splitlines()), 'lines', len(html), 'bytes', html.count('data-map='), 'maps')
