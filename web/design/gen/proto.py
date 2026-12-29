# The interactive prototype (SPEC §13): the markup made live. Reuses parts.py, then writes
# up/Prototype.dc.html with gen/proto-logic.js as the logic.
import pathlib
import parts as g
gen = pathlib.Path(__file__).resolve().parent

def swap(s, old, new):
    assert s.count(old) == 1, old
    return s.replace(old, new)

def head(back_to, title, go):
    return f'<div class="{{{{ phCls }}}}"><button class="icon-btn" aria-label="Back to {back_to}" onclick="{{{{ {go} }}}}"><i class="icon-chevron-left"></i></button><div class="ph-title">{title}</div><span class="ph-sp"></span></div>'

SCROLL = '<div class="{{ psCls }}" onscroll="{{ onScroll }}">'
HOVER = 'onclick="{{ X.go }}" onmouseenter="{{ X.enter }}" onmouseleave="{{ X.leave }}"'
hover = lambda x: HOVER.replace('X', x)
# Credits live in Preferences, About; what a licence wants beside its data sits with that data, in the detail.
FOOT = '<div class="footer">Updated 08:12</div>'
SEARCH = '<div class="{{ phCls }}"><label class="search"><i class="icon-search"></i><input type="search" placeholder="Search routes" aria-label="Search routes" value="{{ q }}" onchange="{{ onQ }}" /></label><button class="icon-btn" aria-label="Preferences" onclick="{{ openPrefs }}"><i class="icon-settings"></i></button></div>'
chip = lambda icon, text: f'<span class="chip"><i class="icon-{icon}"></i>{text}</span>'
# The rain chip says Surface water, in amber, only when it lowered the score and no rain is expected.
WATER = '<svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.8C8 1.8 5.3 4.8 5.3 6.7a2.7 2.7 0 0 0 5.4 0C10.7 4.8 8 1.8 8 1.8z"></path><path d="M1.8 11.4c1 0 1.1-.9 2.1-.9s1.1.9 2.1.9 1.1-.9 2-.9 1.1.9 2.1.9 1.1-.9 2.1-.9 1.1.9 2 .9"></path><path d="M3.4 14.2c1 0 1.1-.9 2.1-.9s1.1.9 2.1.9 1.1-.9 2-.9 1.1.9 2.1.9"></path></svg>'
rainchip = lambda x: f'<sc-if value="{{{{ {x}.water }}}}"><span class="chip water">{WATER}Surface water</span></sc-if><sc-if value="{{{{ {x}.rain }}}}"><span class="{{{{ {x}.rainCls }}}}"><i class="{{{{ {x}.rainIcon }}}}"></i>{{{{ {x}.rain }}}}</span></sc-if>'

# What the panel says when the forecast can't answer (SPEC §7.8). The wording is the extension's.
BANNERS = """
  <sc-if value="{{ offline }}"><div class="stale-line" role="status"><i class="icon-cloud-off"></i><span class="f1">Forecast unavailable. Showing results from 08:12.</span><button class="link" onclick="{{ retry }}">Try Again</button></div></sc-if>
  <sc-if value="{{ patchy }}"><div class="banner" role="status"><i class="icon-cloud-off"></i><span>We couldn't confirm a ride within your limits because some forecasts are unavailable.</span></div></sc-if>
  <sc-if value="{{ limits }}"><div class="banner" role="status"><i class="icon-triangle-alert"></i><span>Each of these rides goes past one of your limits. Here are the best available options.<button class="link" onclick="{{ openPrefs }}">Change Your Limits</button></span></div></sc-if>"""

# Placeholders in the shape of what's coming, so nothing jumps when it lands. They hold still: the pill on the
# map says what's happening.
bar = lambda w, cls='': f'<span class="sk {cls}" style="width: {w}px"></span>'
SK_CARD = f'<div class="card sk-card" aria-hidden="true">{bar(104, "pill")}<div class="hero"><div class="f1 minw0">{bar(168, "h")}{bar(116)}{bar(146)}</div>{bar(44, "n")}</div><div class="chips">{bar(78, "pill")}{bar(114, "pill")}{bar(116, "pill")}{bar(60, "pill")}</div>{bar(172, "t")}</div>'
SK_ROWS = f'<div aria-hidden="true"><div class="section-h">{bar(86, "h")}</div><div class="list">' + ''.join(f'<div class="row"><div class="score">{bar(24, "s")}</div><div class="f1 minw0">{bar(a, "t")}{bar(b, "l")}{bar(b + 44, "l")}</div></div>' for a, b in ((148, 116), (176, 104), (132, 122), (188, 110), (156, 118), (140, 102), (170, 120))) + '</div></div>'
LOADING = SEARCH + f'<div class="panel-s" aria-busy="true">{SK_CARD}{SK_ROWS}</div>'
BRAND = '<div class="panel-h"><span class="ph-name">Ride On</span><button class="icon-btn" aria-label="Preferences" onclick="{{ openPrefs }}"><i class="icon-settings"></i></button></div>'
FAILED = BRAND + '<div class="panel-s"><div class="card empty" role="alert"><div class="e-icon quiet"><i class="icon-cloud-off"></i></div><h2>Couldn\'t load your routes</h2><p>Check your connection and try again.</p><div class="e-acts"><button class="btn tint" onclick="{{ loadAgain }}">Try Again</button></div></div></div>'
# The live sign-in card (web/app/src/pages.tsx) with one line changed. Its buttons are as they are there; this copy leaves
# out the providers' logos.
SIGNED_OUT = '<div class="signin"><img class="app-icon" src="./icon.png" alt="" width="64" height="64" /><h1>Ride On</h1><p>You\'ve been signed out. Sign in to pick up where you left off.</p><button class="sso apple" onclick="{{ signIn }}">Continue with Apple</button><button class="sso google" onclick="{{ signIn }}">Continue with Google</button></div>'

ROWS = lambda rows: f"""<div class="list"><sc-for list="{{{{ {rows} }}}}" as="r"><div class="{{{{ r.cls }}}}" {hover('r')}>
      <div class="score"><sc-if value="{{{{ r.wait }}}}"><span class="sk s"></span></sc-if><sc-if value="{{{{ r.s }}}}"><b class="{{{{ r.gold }}}}">{{{{ r.s }}}}</b></sc-if><span class="bar rline" style="background: {{{{ r.c }}}}"></span></div>
      <div class="f1 minw0">
        <div class="nl"><span class="name">{{{{ r.name }}}}</span><span class="delta">{{{{ r.delta }}}}</span></div>
        <sc-if value="{{{{ r.wait }}}}">{bar(118, "l")}</sc-if><sc-if value="{{{{ r.l1 }}}}"><div class="sub">{{{{ r.l1 }}}}</div></sc-if>
        <div class="sub">{{{{ r.l2 }}}}</div>
        <sc-if value="{{{{ r.below }}}}"><div class="sub warn"><i class="icon-triangle-alert"></i>{{{{ r.below }}}}</div></sc-if>
      </div>
    </div></sc-for></div>"""
HOME = SEARCH + SCROLL + BANNERS + f"""
  <sc-if value="{{{{ wait }}}}">{SK_CARD}</sc-if>
  <sc-if value="{{{{ best }}}}"><div class="{{{{ best.cls }}}}" {hover('best')}>
    <span class="{{{{ best.pillCls }}}}"><i class="{{{{ best.pillIcon }}}}"></i>{{{{ best.pill }}}}</span>
    <div class="hero">
      <div class="f1 minw0"><h2>{{{{ best.name }}}}</h2><div class="dep">{{{{ best.dep }}}}</div><div class="facts">{{{{ best.facts }}}}</div></div>
      <div class="hero-score"><b class="{{{{ best.gold }}}}">{{{{ best.s }}}}</b><span class="bar rline" style="background: {{{{ best.c }}}}"></span><span>{{{{ best.word }}}}</span></div>
    </div>
    <div class="chips">{chip('thermometer', '{{ best.temp }}')}{chip('wind', '{{ best.wind }}')}<span class="chip"><i class="{{{{ best.skyIcon }}}}"></i>{{{{ best.sky }}}}</span>{rainchip('best')}</div>
    <div class="{{{{ best.vcls }}}}"><i class="{{{{ best.vicon }}}}"></i>{{{{ best.verdict }}}}</div>
  </div></sc-if>
  <sc-if value="{{{{ nowindow }}}}"><div>
    <div class="nw-h"><h2>No ride fits your window</h2><div class="sub">Nothing on your shortlist fits 18:00–20:00 in daylight in the next 7 days. This would work:</div></div>
    <div class="nw"><sc-for list="{{{{ windows }}}}" as="w"><button class="{{{{ w.cls }}}}" onclick="{{{{ w.go }}}}"><span class="nl"><b>{{{{ w.name }}}}</b><span class="nw-s">{{{{ w.score }}}}</span></span><span class="sub">{{{{ w.when }}}}</span><span class="nw-r">{{{{ w.ride }}}}</span></button></sc-for></div>
    <button class="btn wide" onclick="{{{{ openPrefs }}}}">Choose My Own Times</button>
  </div></sc-if>
  <sc-if value="{{{{ hasPlans }}}}"><div>
    <div class="section-h"><h3>Planned</h3></div>
    {ROWS('planRows')}
  </div></sc-if>
  <sc-if value="{{{{ hasRows }}}}"><div>
    <div class="section-h"><h3>Shortlist</h3><span>{{{{ slCount }}}}</span></div>
    {ROWS('rows')}
  </div></sc-if>
  <sc-if value="{{{{ leith }}}}"><div>
    <div class="section-h"><h3>Doesn't Fit Your Window</h3></div>
    <div class="list"><div class="{{{{ leith.cls }}}}" {hover('leith')}><div class="score"><i class="icon-clock"></i><span class="bar rline" style="background: {{{{ leith.c }}}}"></span></div><div class="f1 minw0"><div class="name">Leith Hill &amp; the Surrey Hills</div><div class="sub">84.8 km · 1072 m climb</div><div class="sub">Needs about 5 h 10 min. Your window is 09:00–14:00.</div></div></div></div>
  </div></sc-if>
  <sc-if value="{{{{ hasLib }}}}"><div>
    <div class="section-h"><h3>Library</h3><span class="sh-r">{{{{ libCount }}}}<button class="link" onclick="{{{{ openEdit }}}}">Edit</button></span></div>
    <sc-if value="{{{{ libNone }}}}"><p class="hint">Every route is on your shortlist.</p></sc-if><sc-if value="{{{{ libSome }}}}"><div class="list"><sc-for list="{{{{ lib }}}}" as="r"><div class="{{{{ r.cls }}}}" {hover('r')}>
      <div class="thumb"><i class="icon-route"></i></div>
      <div class="f1 minw0"><div class="name">{{{{ r.name }}}}</div><div class="sub">{{{{ r.facts }}}}</div><div class="sub">{{{{ r.src }}}}</div></div>
      <button class="add" onclick="{{{{ r.add }}}}"><i class="icon-plus"></i>Add</button>
    </div></sc-for></div></sc-if>
  </div></sc-if>
  <sc-if value="{{{{ fresh }}}}">{FOOT}</sc-if>
</div>"""

plain_rows = lambda lst: f'<div class="list"><sc-for list="{{{{ {lst} }}}}" as="r"><div class="{{{{ r.cls }}}}" {hover("r")}><div class="thumb"><i class="icon-route"></i></div><div class="f1 minw0"><div class="name">{{{{ r.name }}}}</div><div class="sub">{{{{ r.facts }}}}</div></div></div></sc-for></div>'
PAUSED = SEARCH + SCROLL + f"""
  <div class="card"><div class="pc"><i class="icon-circle-pause"></i><div><div class="pc-t">{{{{ pauseTitle }}}}</div><div class="sub">{{{{ pauseSub }}}}</div></div></div><button class="btn tint" onclick="{{{{ resume }}}}">Resume</button></div>
  <div><div class="section-h"><h3>Shortlist</h3><span>{{{{ slPlain }}}}</span></div>{plain_rows('alpha')}</div>
  <div><div class="section-h"><h3>Library</h3><span class="sh-r">{{{{ libCount }}}}<button class="link" onclick="{{{{ openEdit }}}}">Edit</button></span></div>{plain_rows('libPlain')}</div>
</div>"""

# The compass without its speed: that goes in .cspd, over the SVG, since text holes can't sit in SVG.
COMPASS = swap(g.compass(225, 18), '<text x="52" y="52" class="cs">18</text><text x="52" y="64" class="cu">km/h</text>', '')
WIND_SEGS = [(g.WIND_C[k], b - a) for k, a, b in g.STRETCHES]
WIND_LEGEND = g.legend([(g.WIND_C['t'], 'Tailwind', '~46%'), (g.WIND_C['h'], 'Headwind', '~28%'), (g.WIND_C['c'], 'Crosswind', '~26%')])
PROFILE_LEGEND = g.legend([(g.WIND_C['t'], 'Tailwind', ''), (g.WIND_C['c'], 'Crosswind', ''), (g.WIND_C['h'], 'Headwind', '')])
# When this ride is for: its own best score each day, its starts, its window, and the plan. The list's day strip steps
# aside while a ride is open, so there's only ever one set of days to choose from.
STEP = lambda dn, up, name: f'<span class="stepper"><button aria-label="{name}, earlier" onclick="{{{{ {dn} }}}}"><i class="icon-minus"></i></button><button aria-label="{name}, later" onclick="{{{{ {up} }}}}"><i class="icon-plus"></i></button></span>'
WHEN = f"""<sc-if value="{{{{ d.when }}}}"><div class="when">
    <div class="section-h"><h3>When to Ride</h3></div>
    <div class="card">
      <div class="rweek" role="group" aria-label="This ride's best score each day"><sc-for list="{{{{ d.week }}}}" as="w"><button class="{{{{ w.cls }}}}" aria-pressed="{{{{ w.sel }}}}" aria-label="{{{{ w.label }}}}" onclick="{{{{ w.go }}}}"><sc-if value="{{{{ w.dot }}}}"><span class="pdots"><i style="background: {{{{ w.dot }}}}"></i></span></sc-if><span class="day-n">{{{{ w.d }}}}</span><span class="track"><span class="dbar" style="height: {{{{ w.h }}}}px"></span></span><span class="{{{{ w.scls }}}}">{{{{ w.s }}}}<sc-if value="{{{{ w.rain }}}}"><i class="icon-umbrella"></i></sc-if></span></button></sc-for></div>
      <sc-if value="{{{{ d.scored }}}}"><div class="dtiles"><sc-for list="{{{{ d.tiles }}}}" as="t"><button class="{{{{ t.cls }}}}" aria-pressed="{{{{ t.sel }}}}"><b>{{{{ t.t }}}}</b><span class="dscore"><span class="{{{{ t.gold }}}}">{{{{ t.s }}}}</span></span></button></sc-for></div></sc-if>
      <div class="wtime"><button class="wt" aria-expanded="{{{{ d.timeOpen }}}}" onclick="{{{{ d.timeGo }}}}"><span>Ride window</span><span class="menu">{{{{ d.timeText }}}}<i class="icon-chevrons-up-down"></i></span></button>
        <sc-if value="{{{{ d.timeOpen }}}}"><div class="seg" role="radiogroup" aria-label="Ride window"><sc-for list="{{{{ d.wins }}}}" as="o"><button class="{{{{ o.cls }}}}" role="radio" aria-checked="{{{{ o.on }}}}" onclick="{{{{ o.go }}}}">{{{{ o.t }}}}</button></sc-for></div>
        <sc-if value="{{{{ d.own }}}}"><div class="wown"><span>Leave after</span><b>{{{{ d.from }}}}</b>{STEP('d.fromDown', 'd.fromUp', 'Leave after')}</div><div class="wown"><span>Back by</span><b>{{{{ d.to }}}}</b>{STEP('d.toDown', 'd.toUp', 'Back by')}</div></sc-if></sc-if></div>
      <sc-if value="{{{{ d.planned }}}}"><div class="planned"><i class="icon-calendar-check"></i><span class="f1">{{{{ d.planned }}}}</span><button class="link" onclick="{{{{ unplan }}}}">Remove</button></div></sc-if>
      <sc-if value="{{{{ d.planBtn }}}}"><button class="btn tint" onclick="{{{{ planIt }}}}">{{{{ d.planBtn }}}}</button></sc-if>
    </div>
  </div></sc-if>"""
# Along the Route, next as on iPhone. The hint and the reading share one spot, so the chart never moves.
ALONG = f"""<sc-if value="{{{{ d.hasProf }}}}"><div class="alcard">
    <div class="section-h"><h3>Along the Route</h3></div>
    <div class="card"><div class="pread"><div class="{{{{ d.hintCls }}}}">{{{{ d.hint }}}}</div><b>{{{{ d.read }}}}</b></div><div class="prof" onpointermove="{{{{ onProf }}}}" onpointerleave="{{{{ offProf }}}}">{{{{ d.profile }}}}</div><sc-if value="{{{{ d.scored }}}}">{PROFILE_LEGEND}</sc-if></div>
    <sc-if value="{{{{ d.hills }}}}"><div class="sub note-u">Elevation from Open-Meteo and Copernicus.</div></sc-if>
  </div></sc-if>"""
DETAIL = head('routes', '{{ d.name }}', 'goHome') + SCROLL + f"""
  <div class="dt">
    <sc-if value="{{{{ d.pill }}}}"><span class="{{{{ d.pillCls }}}}"><i class="{{{{ d.pillIcon }}}}"></i>{{{{ d.pill }}}}</span></sc-if>
    <h1>{{{{ d.name }}}}</h1>
    <sc-if value="{{{{ d.dep }}}}"><div class="dep">{{{{ d.dep }}}}</div></sc-if>
    <div class="facts">{{{{ d.facts }}}}</div>
  </div>
  <sc-if value="{{{{ d.unscored }}}}"><div class="card"><div class="pc"><i class="{{{{ d.uIcon }}}}"></i><div><div class="pc-t">{{{{ d.uTitle }}}}</div><div class="sub">{{{{ d.uText }}}}</div></div></div><sc-if value="{{{{ d.btn }}}}"><button class="btn tint" onclick="{{{{ d.btnGo }}}}">{{{{ d.btn }}}}</button></sc-if></div></sc-if>
  <sc-if value="{{{{ d.scored }}}}">
  <div class="card">
    <div class="vc">{{{{ d.ring }}}}<div class="minw0"><div class="vc-band">{{{{ d.word }}}}</div><div class="{{{{ d.vcls }}}}"><i class="{{{{ d.vicon }}}}"></i>{{{{ d.verdict }}}}</div><sc-if value="{{{{ d.sub }}}}"><div class="sub">{{{{ d.sub }}}}</div></sc-if></div></div>
    <div class="notes"><sc-for list="{{{{ d.notes }}}}" as="n"><div><i class="{{{{ n.i }}}}"></i><span>{{{{ n.t }}}}</span></div></sc-for></div>
  </div>
  </sc-if>
  {WHEN}
  {ALONG}
  <sc-if value="{{{{ d.scored }}}}">
  <div>
    <div class="section-h"><h3>Forecast on the Ride</h3></div>
    <div class="card">{{{{ d.fc }}}}</div>
  </div>
  <div class="tcard">
    <div class="section-h"><h3>Temperature on the Ride</h3></div>
    <div class="card">
      <div><div class="wn-h">{{{{ d.temp.headline }}}}</div><div class="sub">{{{{ d.temp.usual }}}}</div></div>
      {{{{ d.temp.chart }}}}
      <div class="legend"><span><i class="k-air"></i>Temperature</span><span><i class="k-feels"></i>Feels like</span><span><i class="k-range"></i>{{{{ d.temp.range }}}}</span><span><i class="k-usual"></i>Usual in October</span></div>
    </div>
  </div>
  <div class="rcard">
    <div class="section-h"><h3>{{{{ d.rain.title }}}}</h3></div>
    <div class="card">
      <div><div class="wn-h">{{{{ d.rain.headline }}}}</div><div class="sub">{{{{ d.rain.sentence }}}}</div></div>
      <sc-if value="{{{{ d.rain.show }}}}"><ol class="rh"><sc-for list="{{{{ d.rain.hours }}}}" as="r"><li class="{{{{ r.cls }}}}"><span class="rh-t">{{{{ r.t }}}}</span><b>{{{{ r.chance }}}}%</b><span class="rh-b"><span style="width: {{{{ r.chance }}}}%"></span></span><span>{{{{ r.word }}}}</span><span class="rh-m">{{{{ r.mm }}}} mm</span></li></sc-for></ol></sc-if>
      <sc-if value="{{{{ d.road }}}}"><div class="road">
        <div><div class="wn-h">{{{{ d.road.headline }}}}</div><div class="sub">After 4 mm of rain in the last day.</div></div>
        <div class="share"><div class="road-bar" role="img" aria-label="{{{{ d.road.label }}}}"><sc-for list="{{{{ d.road.segs }}}}" as="w"><span class="{{{{ w.k }}}}" style="left: {{{{ w.l }}}}%; width: {{{{ w.w }}}}%"></span></sc-for></div><div class="share-ends"><span>Start</span><span>Finish</span></div></div>
        <div class="legend"><span><i class="k-water"></i>Surface water</span><span><i class="k-dry"></i>Dry</span></div>
        <div class="sub">Surface water from Apple Weather.</div>
      </div></sc-if>
    </div>
  </div>
  <div>
    <div class="section-h"><h3>Sky on the Ride</h3></div>
    <div class="card">{{{{ d.sky }}}}</div>
  </div>
  <div class="wcard">
    <div class="section-h"><h3>Wind on the Ride</h3></div>
    <div class="card">
      <div class="wn"><div class="cwrap">{COMPASS}<div class="cspd"><b>{{{{ d.w }}}}</b><small>km/h</small></div></div><div class="minw0"><div class="wn-h">Wind from the south-west</div><div class="sub">{{{{ d.w }}}} km/h on average</div><div class="sub">{{{{ d.gust }}}}</div></div></div>
      {g.share(WIND_SEGS, '{{ d.t0 }}', '{{ d.t1 }}')}
      {WIND_LEGEND}
      <div class="tg"><span>Show wind on the map</span><button class="{{{{ d.windCls }}}}" role="switch" aria-checked="{{{{ d.wind }}}}" aria-label="Show wind on the map" onclick="{{{{ toggleWind }}}}"><i></i></button></div>
    </div>
  </div>
  </sc-if>
  <sc-if value="{{{{ d.scored }}}}"><div>
    <div class="section-h"><h3>Why It Scored {{{{ d.s }}}}</h3></div>
    <div class="list"><sc-for list="{{{{ d.factors }}}}" as="f"><div class="frow"><div class="nl"><span class="fname">{{{{ f.name }}}}</span><b>{{{{ f.v }}}}</b></div><div class="ftrack"><span style="width: {{{{ f.v }}}}%"></span></div><div class="sub">{{{{ f.text }}}}</div></div></sc-for></div>
    <div class="sub note-u">{{{{ d.why }}}}</div>
  </div></sc-if>
  <div class="list acts">
    <sc-if value="{{{{ d.dep }}}}"><button class="act"><i class="icon-calendar-plus"></i>Add to Calendar<span class="act-t">{{{{ d.cal }}}}<i class="icon-chevron-down"></i></span></button></sc-if>
    <sc-if value="{{{{ d.src }}}}"><button class="act"><i class="icon-external-link"></i>Open in cycle.travel</button></sc-if>
    <button class="act"><i class="icon-download"></i>Download GPX</button>
    <sc-if value="{{{{ d.inList }}}}"><button class="act" onclick="{{{{ remove }}}}"><i class="icon-circle-minus"></i>Remove from Shortlist</button></sc-if>
    <button class="act danger" onclick="{{{{ d.del }}}}"><i class="icon-trash-2"></i>Delete Route</button>
  </div>
  <sc-if value="{{{{ d.scored }}}}">{FOOT}</sc-if>
</div>"""

PANEL_S = '<div class="panel-s">'
PAUSE_ROW = g.prow('Pause Ride On', g.switch(False), 'circle-pause', 'gray', 'Hide forecasts, scores and alerts. Your routes stay listed.')
PAUSE_OPTS = '<sc-if value="{{ paused }}"><div class="pblock"><div class="seg auto" role="radiogroup" aria-label="Pause for"><sc-for list="{{ pauseOpts }}" as="o"><button class="{{ o.cls }}" role="radio" aria-checked="{{ o.on }}" onclick="{{ o.go }}">{{ o.t }}</button></sc-for></div></div></sc-if>'
live = lambda page, frm, title, go: swap(swap(page, g.back(frm, title), head(frm, title, go)), PANEL_S, SCROLL)
PREFS = swap(live(g.PREFS, 'routes', 'Preferences', 'goHome'), PAUSE_ROW, PAUSE_ROW.replace(g.switch(False), '<button class="{{ pauseCls }}" role="switch" aria-checked="{{ paused }}" aria-label="Pause Ride On" onclick="{{ togglePause }}"><i></i></button>') + PAUSE_OPTS)
IDEAL = live(g.IDEAL, 'Preferences', 'Ideal Temperature', 'backToPrefs')
WIND = live(g.WIND, 'Preferences', 'Comfortable Wind', 'backToPrefs')

view = lambda flag, body: f'<sc-if value="{{{{ {flag} }}}}"><div class="{{{{ dirCls }}}}">\n{body}\n</div></sc-if>'
DAYS = swap(g.DAYS, 'aria-pressed="{{ d.sel }}"', 'aria-pressed="{{ d.sel }}" onclick="{{ d.go }}"')
GLANCE = f"""<div class="glance glass {{{{ theme }}}}" role="tooltip"><sc-for list="{{{{ glance }}}}" as="g"><div class="g-item">
  <div class="name">{{{{ g.name }}}}</div>
  <sc-if value="{{{{ g.scored }}}}"><div class="g-score"><b class="{{{{ g.gold }}}}">{{{{ g.s }}}}</b><span class="bar rline" style="background: {{{{ g.c }}}}"></span>{{{{ g.word }}}}</div><div class="sub">{{{{ g.sub }}}}</div><div class="chips">{chip('thermometer', '{{ g.temp }}')}{chip('wind', '{{ g.wind }}')}{rainchip('g')}</div><div class="{{{{ g.vcls }}}}"><i class="{{{{ g.vicon }}}}"></i>{{{{ g.verdict }}}}</div></sc-if>
  <sc-if value="{{{{ g.plain }}}}"><div class="sub">{{{{ g.sub }}}}</div><div class="sub">{{{{ g.note }}}}</div></sc-if>
</div></sc-for></div>"""
POP = """<div class="pop glass {{ theme }}" role="dialog" aria-label="Your shortlist is full"><div class="pop-h"><h3>Your shortlist is full</h3><div class="sub">Choose one to swap out for {{ popAdd }}. A shortlist holds 12.</div></div><div class="pop-l" role="radiogroup"><sc-for list="{{ popRows }}" as="r"><div class="{{ r.cls }}" role="radio" aria-checked="{{ r.on }}" onclick="{{ r.go }}"><span class="{{ r.rcls }}"><sc-if value="{{ r.on }}"><i class="icon-check"></i></sc-if></span><span class="name">{{ r.name }}</span><sc-if value="{{ r.scored }}"><b class="{{ r.gold }}">{{ r.s }}</b><span class="bar rline" style="background: {{ r.c }}"></span></sc-if><sc-if value="{{ r.nofit }}"><span class="sub">Doesn't fit</span></sc-if></div></sc-for></div><div class="pop-a"><button class="btn" onclick="{{ cancelPop }}">Cancel</button><button class="btn tint" onclick="{{ swap }}">Swap</button></div></div>"""
# Every route in one list to tick, shortlisted ones too. The map goes quiet and the ticked ones turn red on it.
EDIT = swap(SEARCH, SEARCH[SEARCH.index('<button class="icon-btn"'):], '<button class="btn done" onclick="{{ goHome }}">Done</button></div>') + SCROLL + f"""
  <div>
    <div class="section-h"><h3>Edit Library</h3><span>{{{{ editCount }}}}</span></div>
    <div class="list"><sc-for list="{{{{ editRows }}}}" as="r"><div class="{{{{ r.cls }}}}" role="checkbox" aria-checked="{{{{ r.ticked }}}}" {hover('r')}>
      <span class="{{{{ r.tcls }}}}"><sc-if value="{{{{ r.ticked }}}}"><i class="icon-check"></i></sc-if></span>
      <div class="f1 minw0"><div class="name">{{{{ r.name }}}}</div><div class="sub">{{{{ r.facts }}}}</div><div class="sub">{{{{ r.where }}}}</div></div>
    </div></sc-for></div>
  </div>
</div>
<div class="editbar"><button class="{{{{ delCls }}}}" disabled="{{{{ noTicks }}}}" onclick="{{{{ askTicked }}}}">{{{{ delText }}}}</button></div>"""
ASK = """<div class="pop ask glass {{ theme }}" role="alertdialog" aria-label="{{ ask.title }}"><div class="pop-h"><h3>{{ ask.title }}</h3><div class="sub">{{ ask.text }}</div></div><div class="pop-a"><button class="btn" onclick="{{ cancelAsk }}">Cancel</button><button class="btn del" onclick="{{ deleteNow }}">Delete</button></div></div>"""
GUIDE = """<div class="guide" role="region" aria-label="Prototype guide">
  <div class="g-h"><span>{{ stepText }}</span><span class="dots"><sc-for list="{{ dots }}" as="x"><span class="dot {{ x }}"></span></sc-for></span></div>
  <div class="g-label">{{ stepLabel }}</div>
  <label class="g-s">State<select value="{{ scene }}" onchange="{{ setScene }}"><option value="ok">All good</option><option value="patchy">Partly missing</option><option value="limits">Past your limits</option><option value="none">No ride fits</option><option value="offline">Couldn't refresh</option><option value="first">First load</option><option value="failed">First load failed</option><option value="out">Signed out</option><option value="noele">No elevation data</option></select></label>
  <div class="g-a"><sc-if value="{{ canDo }}"><button class="go" onclick="{{ doIt }}">Do it</button></sc-if><button onclick="{{ restart }}">Restart</button><div class="seg" role="radiogroup" aria-label="Viewport"><button class="{{ deskCls }}" role="radio" aria-checked="{{ isDesk }}" onclick="{{ toDesk }}">Desktop</button><button class="{{ phoneCls }}" role="radio" aria-checked="{{ isPhone }}" onclick="{{ toPhone }}">Mobile</button></div></div>
</div>"""

TEMPLATE = f"""<div class="proto" data-screen-label="Prototype">
<div class="{{{{ frameCls }}}}">
<div class="map" data-live=""></div>
<sc-if value="{{{{ isPhone }}}}"><div class="statusbar">08:14<span><i class="icon-signal"></i><i class="icon-wifi"></i><i class="icon-battery-full"></i></span></div></sc-if>
<sc-if value="{{{{ showCtl }}}}"><div class="controls"><button class="icon-btn glass" aria-label="Appearance" onclick="{{{{ toggleTheme }}}}"><i class="icon-sun-moon"></i></button></div></sc-if>
<sc-if value="{{{{ showDays }}}}">{DAYS}</sc-if>
<aside class="{{{{ asideCls }}}}">
<sc-if value="{{{{ grabs }}}}"><div class="grab" onpointerdown="{{{{ grabDown }}}}" onpointerup="{{{{ grabUp }}}}"><div class="grabber"></div></div></sc-if>
{view('isHome', HOME)}
{view('isLoad', LOADING)}
{view('isFailed', FAILED)}
{view('isOut', SIGNED_OUT)}
{view('isPausedHome', PAUSED)}
{view('isDetail', DETAIL)}
{view('isPrefs', PREFS)}
{view('isIdeal', IDEAL)}
{view('isWind', WIND)}
{view('isEdit', EDIT)}
</aside>
<sc-if value="{{{{ pill }}}}"><div class="checkpill glass" role="status"><i class="icon-loader-circle spin"></i>{{{{ pillText }}}}</div></sc-if>
<sc-if value="{{{{ showGlance }}}}"><sc-if value="{{{{ glanceDemo }}}}">{g.CURSOR}</sc-if>{GLANCE}</sc-if>
<sc-if value="{{{{ pop }}}}">{POP}</sc-if>
<sc-if value="{{{{ ask }}}}">{ASK}</sc-if>
<sc-if value="{{{{ toast }}}}"><div class="toast glass {{{{ theme }}}}" role="status"><span>{{{{ toast.text }}}}</span><sc-if value="{{{{ toast.undo }}}}"><button class="btn" onclick="{{{{ undo }}}}">Undo</button></sc-if></div></sc-if>
<sc-if value="{{{{ isDesk }}}}"><div class="osm">© OpenStreetMap</div></sc-if>
</div>
{GUIDE}
</div>"""

SCRIPT = (gen / 'proto-logic.js').read_text()
html = f"""<!DOCTYPE html><html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><script src="./support.js"></script></head><body><x-dc><helmet data-dc-atomics><title>Ride On Web: prototype</title><link rel="stylesheet" href="https://unpkg.com/lucide-static@0.469.0/font/lucide.css" /><link rel="stylesheet" href="./ride-on.css" /><link rel="stylesheet" href="./proto.css" /><script src="./map/routes.js"></script><script src="./map/elev.js"></script><script src="./map/cyclemap.js"></script><script src="./map/live.js"></script><script src="./glass.js"></script></helmet>
{TEMPLATE}
</x-dc><script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":1440,"height":900}}}}'>{SCRIPT}</script></body></html>
"""
(gen.parent / 'up' / 'Prototype.dc.html').write_text(html)
(gen / 'proto-check.js').write_text(SCRIPT)
print(len(html.splitlines()), 'lines', len(html), 'bytes')
