use super::*;
use scoring::{Model, Row};

#[derive(Serialize)]
pub(super) struct Summary {
    conditions: Conditions,
    hours: Vec<Option<Conditions>>,
    failures: Vec<[f64; 3]>,
}
#[derive(Serialize)]
struct Conditions {
    wind: [f64; 3],
    sky: [f64; 8],
    direction: Option<u16>,
    averages: [f64; 4],
    cloud: [f64; 2],
    km: f64,
    temperature: [f64; 2],
    maxima: [f64; 4],
    rain: bool,
    probability: f64,
    rate: f64,
    assisted: f64,
}
fn direction(rows: &[Row]) -> Option<u16> {
    let (mut north, mut east, mut directed, mut distance, mut speed) = (0., 0., 0., 0., 0.);
    for r in rows {
        distance += r.length;
        speed += r.speed * r.length;
        if r.speed < 3. {
            continue;
        }
        let angle = r.direction * PI / 180.;
        north += angle.cos() * r.length;
        east += angle.sin() * r.length;
        directed += r.length;
    }
    if speed / distance < 3. || directed == 0. || north.hypot(east) / directed < 0.3 {
        return None;
    }
    Some(((east.atan2(north) * 180. / PI + 360.) % 360.).round() as u16 % 360)
}
fn effect(r: &Row) -> usize {
    if r.cross > r.head.abs() {
        2
    } else {
        usize::from(r.head <= 0.)
    }
}
fn conditions(rows: &[Row]) -> Conditions {
    let mut metres = 0.;
    let mut wind = [0.; 3];
    let mut sky = [0.; 8];
    let mut averages = [0.; 4];
    let mut maxima = [0_f64; 4];
    let (mut cover, mut most, mut assisted) = (0., 0_f64, 0.);
    let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut probability, mut rate, mut rain) = (0_f64, 0_f64, false);
    for r in rows {
        metres += r.length;
        wind[effect(r)] += r.length;
        sky[r.sky as usize - 1] += r.length;
        for (sum, v) in
            averages
                .iter_mut()
                .zip([r.speed, r.head.max(0.), (-r.head).max(0.), r.cross])
        {
            *sum += v * r.length;
        }
        for (max, v) in maxima.iter_mut().zip([r.head, r.cross, r.gust, r.adverse]) {
            *max = max.max(v);
        }
        cover += r.cloud * r.length;
        most = most.max(r.cloud);
        low = low.min(r.low);
        high = high.max(r.high);
        rain |= r.rain || r.rate >= 0.5;
        probability = probability.max(r.probability);
        rate = rate.max(r.rate);
        if -r.head >= 3. && -r.head > r.cross {
            assisted += r.length;
        }
    }
    let mean = |x: f64| round(x / metres);
    Conditions {
        wind: wind.map(mean),
        sky: sky.map(mean),
        direction: direction(rows),
        averages: averages.map(mean),
        cloud: [mean(cover), round(most)],
        km: round(metres / 1000.),
        temperature: [tenth(low), tenth(high)],
        maxima: maxima.map(round),
        rain,
        probability,
        rate: round(rate),
        assisted: mean(assisted),
    }
}
pub(super) fn summary(model: &Model, rows: &[Row], start: f64) -> Summary {
    let mut remaining = rows;
    let hours = (0..(model.duration / HOUR).ceil() as usize)
        .map(|i| {
            let end = start + (i + 1) as f64 * HOUR;
            let n = remaining.partition_point(|r| r.at < end);
            let (section, rest) = remaining.split_at(n);
            remaining = rest;
            (!section.is_empty()).then(|| conditions(section))
        })
        .collect();
    let failures = rows
        .iter()
        .filter(|r| r.gust > model.input.gust_limit)
        .map(|r| [round(r.from / 1000.), round(r.to / 1000.), r.at.trunc()])
        .collect();
    Summary {
        conditions: conditions(rows),
        hours,
        failures,
    }
}

#[derive(Serialize)]
struct Stretch(f64, f64, u64, u64, usize, Option<u16>, f64, f64);
fn stretches(model: &Model, start: f64) -> Vec<Stretch> {
    let time = |m| (start + model.duration * m / model.route.distance) as u64;
    let group = |r: &Row| {
        if r.speed < 10. {
            (3, 0)
        } else {
            (
                effect(r),
                (((r.direction + 22.5) % 360.) / 45.).floor() as u8,
            )
        }
    };
    let rows = model.rows(start);
    rows.chunk_by(|a, b| group(a) == group(b))
        .map(|g| {
            let first = &g[0];
            let last = g.last().unwrap();
            let avg = g.iter().map(|r| r.speed * r.length).sum::<f64>() / (last.to - first.from);
            let max = g.iter().map(|r| r.adverse).fold(0., f64::max);
            Stretch(
                first.from,
                last.to,
                time(first.from),
                time(last.to),
                group(first).0,
                direction(g),
                round(avg),
                round(max),
            )
        })
        .collect()
}

#[derive(Serialize)]
struct Visit {
    period: [u64; 2],
    temperatures: Vec<(u64, f64)>,
    gusts: Vec<(u64, f64)>,
}
fn forecast(input: &Input, route: &Route, start: f64, duration: f64) -> Vec<Visit> {
    let time = |m: f64| start + duration * m / route.distance;
    route
        .legs
        .chunk_by(|a, b| a.site == b.site)
        .map(|legs| {
            let a = time(legs[0].from);
            let b = time(legs.last().unwrap().to);
            let site = &input.sites[legs[0].site];
            let first = input.hour(a);
            let end = ((b - input.midnight[0]) / HOUR).ceil() as usize;
            let temperatures = (first..=end)
                .map(|i| (input.at(i) as u64, site.hours[i].0))
                .collect();
            let gusts = (first..end)
                .map(|i| (input.at(i) as u64, (site.hours[i].3 * 360.).round() / 100.))
                .collect();
            Visit {
                period: [a as u64, b as u64],
                temperatures,
                gusts,
            }
        })
        .collect()
}

#[derive(Serialize)]
struct Chart {
    points: Vec<[f64; 4]>,
    difference: f64,
}
fn chart(input: &Input, route: &Route, start: f64, end: f64) -> Chart {
    let duration = end - start;
    let time = |m: f64| start + duration * m / route.distance;
    let mut low = 0.;
    let mut high = 0.;
    let mut integral = 0.;
    let read = |l: &Leg, t: f64| {
        [
            t,
            input.temperature(l.site, t, false),
            input.temperature(l.site, t, true),
        ]
    };
    let mut extrema = [None::<[f64; 3]>; 4];
    for l in &route.legs {
        let (a, b) = (time(l.from), time(l.to));
        low += l.low * (l.to - l.from);
        high += l.high * (l.to - l.from);
        let mut last = read(l, a);
        let mut area = 0.;
        // Hourly knots and both ends capture all extrema on complete, linear series.
        let knots = (input.hour(a) + 1..=input.hour(b))
            .map(|i| input.at(i))
            .filter(|&t| t < b);
        for t in std::iter::once(a).chain(knots).chain([b]) {
            let mut p = read(l, t);
            area += (p[1] + last[1]) / 2. * (t - last[0]);
            last = p;
            if t == b && b < end {
                p[0] -= 1_f64.min((b - a) / 2.);
            }
            for (i, v) in extrema.iter_mut().enumerate() {
                let k = 1 + i / 2;
                if v.is_none_or(|old| {
                    if i % 2 == 0 {
                        p[k] < old[k]
                    } else {
                        p[k] > old[k]
                    }
                }) {
                    *v = Some(p);
                }
            }
        }
        integral += area / (b - a) * (b - a);
    }
    let (low, high) = (tenth(low / route.distance), tenth(high / route.distance));
    let usual = |t: f64| {
        let hour = ((t.trunc() - input.midnight[0]) / HOUR) % 24.;
        let fraction = if !(5. ..=21.).contains(&hour) {
            0.
        } else if hour <= 15. {
            (1. - (PI * (hour - 5.) / 10.).cos()) / 2.
        } else {
            (1. + (PI * (hour - 15.) / 6.).cos()) / 2.
        };
        low + (high - low) * fraction
    };
    let mut points = Vec::new();
    let mut leg = 0;
    let mut t = start;
    let mut normal = 0.;
    while t < end {
        while leg + 1 < route.legs.len() && time(route.legs[leg].to) <= t {
            leg += 1;
        }
        points.push(read(&route.legs[leg], t));
        let next = (t + 600_000.).min(end);
        normal += (usual(t) + usual(next)) / 2. * (next - t);
        t = next;
    }
    points.push(read(route.legs.last().unwrap(), end));
    points.extend(extrema.into_iter().flatten());
    points.sort_by(|a, b| a[0].total_cmp(&b[0]));
    points.dedup_by(|a, b| {
        if a[0] == b[0] {
            *b = *a;
            true
        } else {
            false
        }
    });
    let points = points
        .into_iter()
        .map(|[t, air, feels]| {
            [
                (t - start) / 60_000.,
                tenth(air),
                tenth(feels),
                tenth(usual(t)),
            ]
        })
        .collect();
    Chart {
        points,
        difference: tenth(integral / duration - normal / duration),
    }
}
#[derive(Serialize)]
pub(super) struct Ride {
    summary: Summary,
    stretches: Vec<Stretch>,
    forecast: Vec<Visit>,
    chart: Chart,
}
pub(super) fn ride(model: &Model, score: &Score, summary: Summary) -> Ride {
    let (start, end) = (score.start as f64, score.finish as f64);
    Ride {
        summary,
        stretches: stretches(model, start),
        forecast: forecast(model.input, model.route, start, end - start),
        chart: chart(model.input, model.route, start, end),
    }
}
