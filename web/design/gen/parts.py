# The markup the prototype is built from: shared helpers, the compass and the settings pages.
# proto.py turns this into up/Prototype.dc.html; boards.py snapshots that into the static boards.
import math

DAYS = """<div class="daystrip glass" role="group" aria-label="Day"><sc-for list="{{ days }}" as="d"><button class="day {{ d.cls }}" aria-pressed="{{ d.sel }}" aria-label="{{ d.label }}"><sc-if value="{{ d.dots }}"><span class="pdots"><sc-for list="{{ d.dots }}" as="c"><i style="background: {{ c }}"></i></sc-for></span></sc-if><span class="day-n">{{ d.d }}</span><span class="track"><span class="dbar" style="height: {{ d.h }}px"></span></span><span class="{{ d.scls }}">{{ d.s }}<sc-if value="{{ d.rain }}"><i class="icon-umbrella" aria-label="Nothing fits"></i></sc-if></span></button></sc-for></div>"""

WIND_C = {'t': 'var(--band-great)', 'c': 'var(--status-crosswind)', 'h': 'var(--status-headwind)'}
STRETCHES = [('c', 0, 5), ('h', 5, 19), ('c', 19, 27), ('t', 27, 49.6)]

def share(segs, start, end):
    bar = ''.join(f'<span style="flex: {w}; background: {c}"></span>' for c, w in segs)
    return f'<div class="share"><div class="share-bar">{bar}</div><div class="share-ends"><span>{start}</span><span>{end}</span></div></div>'

def legend(items):
    return '<div class="legend">' + ''.join(f'<span><i style="background: {c}"></i>{n} <b>{v}</b></span>' for c, n, v in items) + '</div>'

def compass(deg_from, speed):
    c = 2 * math.pi * 44
    ticks = f'<circle cx="52" cy="52" r="44" class="tk" stroke-dasharray="1 {c / 72 - 1:.3f}" transform="rotate(-90.5 52 52)" />' + ''.join(f'<line x1="52" y1="4" x2="52" y2="12" transform="rotate({a} 52 52)" class="tk-m" />' for a in (0, 90, 180, 270))
    labels = ''.join(f'<text x="{x}" y="{y}" class="{"cn" if t == "N" else ""}">{t}</text>' for t, x, y in [('N', 52, 24), ('E', 82, 56), ('S', 52, 86), ('W', 22, 56)])
    # The arrow crosses the dial the way the wind blows (from deg_from), with a gap for the speed.
    arrow = f"""<g transform="rotate({deg_from + 180} 52 52)"><line x1="52" y1="96" x2="52" y2="75" class="ar" /><circle cx="52" cy="96" r="3.5" class="ah" /><line x1="52" y1="29" x2="52" y2="12" class="ar" /><path d="M52 7 l-6 9 h12 z" class="ah" /></g>"""
    return f'<svg class="compass" width="104" height="104" viewBox="0 0 104 104" aria-hidden="true">{ticks}{labels}{arrow}<text x="52" y="52" class="cs">{speed}</text><text x="52" y="64" class="cu">km/h</text></svg>'

# ConditionPalette.color(forTemperatureC:) as a continuous ramp, -5° to 35°.
RAMP = [(-5, (13, 38, 140)), (4, (102, 178, 255)), (14, (52, 199, 89)), (21, (255, 204, 0)), (27, (255, 149, 0)), (33, (255, 59, 48))]

def ramp(t):
    for (t0, c0), (t1, c1) in zip(RAMP, RAMP[1:]):
        if t <= t1:
            k = max(0, (t - t0) / (t1 - t0))
            return '#' + ''.join(f'{round(a + k * (b - a)):02x}' for a, b in zip(c0, c1))
    return '#%02x%02x%02x' % RAMP[-1][1]

tpos = lambda t: (t + 5) / 40 * 100
RAMP_CSS = 'linear-gradient(90deg, ' + ', '.join(f'rgb{c} {tpos(t):.1f}%' for t, c in RAMP) + ')'
C = dict(orange='#ff9500', cyan='#32ade6', yellow='#ffcc00', blue='#007aff', green='#34c759', purple='#af52de', teal='#30b0c7', indigo='#5856d6', red='#ff3b30', slate='#667894', gray='#8e8e93', black='#1c1c1e')

def prow(label, right='', icon=None, color='gray', sub='', cls=''):
    ic = f'<span class="ico" style="background: {C.get(color, color)}"><i class="icon-{icon}"></i></span>' if icon else ''
    sb = f'<span class="sub">{sub}</span>' if sub else ''
    return f'<div class="prow {cls}">{ic}<div class="f1"><span class="pl">{label}</span>{sb}</div>{right}</div>'

chev = lambda v: f'<span class="pv">{v}</span><i class="icon-chevron-right chev"></i>'
menu = lambda v: f'<span class="menu">{v}<i class="icon-chevrons-up-down"></i></span>'
step = lambda v: f'<span class="pv">{v}</span><span class="stepper"><span><i class="icon-minus"></i></span><span><i class="icon-plus"></i></span></span>'
pv = lambda v: f'<span class="pv">{v}</span>'
tpill = lambda v: f'<span class="tpill">{v}</span>'
seg = lambda opts, on, cls='': f'<div class="seg {cls}" role="radiogroup">' + ''.join(f'<span class="{"on" if i == on else ""}" role="radio" aria-checked="{str(i == on).lower()}">{o}</span>' for i, o in enumerate(opts)) + '</div>'
switch = lambda on: f'<span class="switch{" on" if on else ""}" role="switch" aria-checked="{str(on).lower()}"><i></i></span>'
EXT = '<i class="icon-arrow-up-right chev"></i>'
scale = lambda ticks: '<div class="rscale">' + ''.join(f'<span style="--p: {p:.1f}">{t}</span>' for p, t in ticks) + '</div>'

def sec(title, rows, foot='', cls=''):
    h = f'<div class="section-h"><h3>{title}</h3></div>' if title else ''
    f = f'<div class="sub note-u">{foot}</div>' if foot else ''
    return f'<div>{h}<div class="list {cls}">{rows}</div>{f}</div>'

def rng(a, b, temp=False):
    track = f'<span class="rt" style="background: {RAMP_CSS}"></span><span class="rd rd1"></span><span class="rd rd2"></span>' if temp else '<span class="rt"></span><span class="rf"></span>'
    return f'<div class="range{" ramp" if temp else ""}" style="--a: {a:.1f}; --b: {b:.1f}">{track}<span class="th ta"></span><span class="th tb"></span></div>'

back = lambda to, title: f'<div class="panel-h"><button class="icon-btn" aria-label="Back to {to}"><i class="icon-chevron-left"></i></button><div class="ph-title">{title}</div><span class="ph-sp"></span></div>'
MORE = '<button class="icon-btn sm" aria-label="Passkey options"><i class="icon-ellipsis"></i></button>'

# New controls are real buttons, so Tab reaches them.
tapsw = lambda name, label: f'<button class="{{{{ {name}Cls }}}}" role="switch" aria-checked="{{{{ {name} }}}}" aria-label="{label}" onclick="{{{{ {name}Go }}}}"><i></i></button>'
taprow = lambda label, right, icon, color, go: prow(label, right, icon, color).replace('<div class="prow ">', f'<button class="prow tap" onclick="{{{{ {go} }}}}">').removesuffix('</div>') + '</button>'
tapstep = lambda v, down, up, what: f'<span class="pv">{v}</span><span class="stepper"><button aria-label="{what}, lower" onclick="{{{{ {down} }}}}"><i class="icon-minus"></i></button><button aria-label="{what}, higher" onclick="{{{{ {up} }}}}"><i class="icon-plus"></i></button></span>'

PREFS = back('routes', 'Preferences') + f"""
<div class="panel-s">
  <div class="dt"><h1>Preferences</h1><div class="sub">Changes re-rank your rides straight away.</div></div>
  {sec('What Makes a Good Ride', ''.join([
      taprow('Ideal Temperature', chev('{{ idealText }}'), 'thermometer', 'orange', 'openIdeal'),
      taprow('Comfortable Wind', chev('{{ windText }}'), 'wind', 'cyan', 'openWind'),
      prow('Sunshine', menu('Nice to Have'), 'sun', 'yellow'),
      prow('Rain', menu('Prefer Dry'), 'cloud-rain', 'blue'),
      prow('Prefer Dry Roads', tapsw('dry', 'Prefer Dry Roads'), 'waves', '#3f7f9a'),
      taprow('Climbing', menu('{{ climbText }}'), 'mountain', 'green', 'climbGo'),
      prow('Recently Ridden', menu('Prefer Variety'), 'repeat', 'purple'),
  ]), 'Prefer Variety scores a route lower if you rode it in the last 28 days.')}
  {sec('Distance', prow('Distance', pv('20–60 km'), 'route', 'teal') + f'<div class="pblock">{seg(["No limit", "Choose a range"], 1)}{rng(20, 60)}{scale([(0, "0"), (50, "50"), (100, "100")])}</div>',
      "Routes outside the range stay in your library, but aren't recommended.")}
  {sec('When', f'<div class="pblock">{seg(["Daylight hours", "Choose times"], 1)}</div>' + prow('Leave After', tpill('{{ leave }}'), 'clock-9', 'orange') + prow('Back By', tpill('{{ backBy }}'), 'clock-2', 'indigo'),
      'Ride On finds the best start inside this window, every day.')}
  {sec('Deal-Breakers', ''.join([
      taprow('Never Colder Than', chev('{{ coldText }}'), 'thermometer-snowflake', 'blue', 'openIdeal'),
      taprow('Never Hotter Than', chev('{{ hotText }}'), 'thermometer-sun', 'red', 'openIdeal'),
      taprow('Gust Limit', chev('{{ gustText }}'), 'wind', 'slate', 'openWind'),
      prow('Chance of Rain', menu('60%'), 'umbrella', 'teal'),
  ]), 'A ride past any of these is marked Below your minimums, whatever it scores.')}
  {sec('Riding', prow('Average Speed', step('22 km/h'), 'gauge', 'green') + prow('Try Departures Every', menu('30 min'), 'timer', 'gray'),
      'Sets how long each route takes you, so departures fit your window.')}
  {sec('Weather', prow('Forecast Provider', menu('Met Office'), 'cloud', '#5e8bb5') + prow('Forecast Retrieved', pv('08:10'), 'clock', 'gray'), 'Every score uses this forecast. Surface water and recent temperatures always come from Apple Weather.')}
  {sec('Units', prow('Temperature', seg(['°C', '°F'], 0, 'sm')) + prow('Speed', seg(['km/h', 'mph'], 0, 'sm')) + prow('Distance', seg(['km', 'mi'], 0, 'sm')), cls='plain')}
  {sec('', prow('Pause Ride On', switch(False), 'circle-pause', 'gray', 'Hide forecasts, scores and alerts. Your routes stay listed.'))}
  {sec('Account', prow('Email', pv('rider@example.com'), 'user-round', 'black') + prow('Sign-In Methods', chev('2'), 'shield-check', 'green'))}
  {sec('Passkeys', ''.join([
      prow('MacBook Pro', MORE, 'key-round', 'gray', 'iCloud Keychain · added 2 Oct'),
      prow('Pixel 9', MORE, 'key-round', 'gray', 'Google Password Manager · added 14 Oct'),
      prow('Add a Passkey', '', 'plus', 'var(--accent)', cls='acc'),
  ]), 'Sign in with Face ID, Touch ID or your phone. No password to remember.')}
  {sec('', prow('Sign Out', cls='danger'), "You'll stay signed in on your other devices.", 'plain')}
  {sec('About', ''.join([
      prow('OpenStreetMap', EXT, sub='Map data © OpenStreetMap contributors'),
      prow('Protomaps', EXT, sub='Basemap'),
      prow('Mapterhorn', EXT, sub='Terrain and hillshading'),
      prow('Ordnance Survey', EXT, sub='Contains OS data © Crown copyright and database right 2026'),
      prow('Open-Meteo', EXT, sub='Elevation, from the Copernicus DEM'),
      prow('Met Office', EXT, sub='Powered by Met Office data. Contains Met Office data licensed under the Open Government Licence v3.0.'),
      prow('Apple Weather', EXT, sub='Surface water and recent temperatures'),
      prow('Version', pv('1.0 (Dec 2026)')),
  ]), cls='plain')}
</div>"""

IDEAL = back('Preferences', 'Ideal Temperature') + f"""
<div class="panel-s">
  <div class="dt"><h1>Ideal Temperature</h1></div>
  <div class="card">
    <div class="tr-read"><b>{{{{ idealText }}}}</b><span class="sub">The range you'd happily ride in</span></div>
    {rng(0, 0, True).replace('--a: 0.0; --b: 0.0">', '--a: {{ ia }}; --b: {{ ib }}" role="group" aria-label="Ideal temperature range" onpointerdown="{{ rangeDown }}" onpointermove="{{ rangeMove }}" onpointerup="{{ rangeUp }}">')}
    {scale([(tpos(t), f'{t}°') for t in (0, 10, 20, 30)])}
    <div class="sub">A ride that starts or ends outside it scores lower. Never Colder Than and Never Hotter Than are the hard limits.</div>
  </div>
  {sec('', prow('Seasonal Scoring', tapsw('adaptive', 'Seasonal Scoring')), 'Cooler or cloudier rides can score higher when conditions are typical for the area and time of year.', 'plain')}
  <div>
    <div class="section-h"><h3>How Your Routes Fit</h3></div>
    <div class="card"><sc-for list="{{{{ fits }}}}" as="f"><div class="tfit"><span class="name">{{{{ f.name }}}}</span><span class="tbar"><span class="tideal" style="left: {{{{ f.il }}}}%; right: {{{{ f.ir }}}}%"></span><span class="tspan" style="left: {{{{ f.sl }}}}%; right: {{{{ f.sr }}}}%; background: {{{{ f.bg }}}}"></span></span><span class="{{{{ f.cls }}}}">{{{{ f.v }}}}</span></div></sc-for></div>
    <div class="sub note-u">{{{{ fitsNote }}}}</div>
  </div>
  {sec('Deal-Breakers', ''.join([
      prow('Never Colder Than', tapstep('{{ coldText }}', 'colder', 'warmer', 'Never colder than')),
      prow('Vary by Month', tapsw('monthly', 'Vary by Month')),
      '<sc-if value="{{ monthly }}"><div class="pblock"><div class="months" role="radiogroup" aria-label="Month to set"><sc-for list="{{ months }}" as="m"><button class="{{ m.cls }}" role="radio" aria-checked="{{ m.on }}" aria-label="{{ m.label }}" onclick="{{ m.go }}"><span class="m-v">{{ m.v }}</span><span class="m-b" style="height: {{ m.h }}px"></span><span class="m-n">{{ m.n }}</span></button></sc-for></div><div class="sub">Pick a month, then set its limit above. The others keep theirs.</div></div></sc-if>',
      prow('Never Hotter Than', tapstep('{{ hotText }}', 'hotDown', 'hotUp', 'Never hotter than')),
  ]), 'Rides outside these are marked Below your minimums.', 'plain')}
</div>"""

# Comfortable Wind: the iOS app's page (DESIGN-SYSTEM.md, the wind envelope) with the extension's Ideal wind choice.
slider = lambda label, key, lo, hi: f'<label class="pblock"><span class="nl"><span>{label}</span><span class="pv">{{{{ {key}Text }}}}</span></span><input class="slider" type="range" min="{lo}" max="{hi}" value="{{{{ {key} }}}}" style="--v: {{{{ {key}Pct }}}}%" oninput="{{{{ {key}Set }}}}" onchange="{{{{ {key}Set }}}}" /></label>'
WIND = back('Preferences', 'Comfortable Wind') + f"""
<div class="panel-s">
  <div class="dt"><h1>Comfortable Wind</h1></div>
  <div class="card dialc">
    <div class="dialw" onpointerdown="{{{{ dialDown }}}}" onpointermove="{{{{ dialMove }}}}" onpointerup="{{{{ dialUp }}}}">{{{{ dial }}}}</div>
    <div class="sub">You ride up the page. The shaded shape is wind you're happy with, and the dashed ring is your gust limit, in km/h.</div>
  </div>
  <div>
    <div class="section-h"><h3>Ideal Wind</h3></div>
    <div class="list"><div class="pblock"><div class="seg" role="radiogroup" aria-label="Ideal wind"><button class="{{{{ calmCls }}}}" role="radio" aria-checked="{{{{ calm }}}}" onclick="{{{{ setCalm }}}}">Calm</button><button class="{{{{ tailCls }}}}" role="radio" aria-checked="{{{{ tail }}}}" onclick="{{{{ setTail }}}}">Tailwind</button></div></div></div>
    <div class="sub note-u">{{{{ idealWindNote }}}}</div>
  </div>
  {sec('Limits', slider('Headwind', 'head', 5, 40) + slider('Crosswind', 'cross', 5, 40) + slider('Gust Limit', 'gustMax', 20, 80), 'Wind over your headwind or crosswind comfort scores lower. Gusts over the limit mark a ride Below your minimums.', 'plain')}
  <div>
    <div class="section-h"><h3>How Your Routes Fit</h3></div>
    <div class="list plain"><sc-for list="{{{{ windFits }}}}" as="f"><div class="prow"><div class="f1"><span class="pl">{{{{ f.name }}}}</span><span class="sub">{{{{ f.sub }}}}</span></div><span class="{{{{ f.cls }}}}">{{{{ f.v }}}}</span></div></sc-for></div>
    <div class="sub note-u">{{{{ fitsNote }}}}</div>
  </div>
</div>"""

CURSOR = '''<div class="cursor" aria-hidden="true"><svg width="18" height="22" viewBox="0 0 18 22"><path d="M1 1 L1 17 L5.5 13 L8.5 20.5 L11.5 19.2 L8.6 12 L15 12 Z" fill="#000" stroke="#fff" stroke-width="1.5" stroke-linejoin="round" /></svg></div>'''
