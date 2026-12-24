//! Benchmark port of comfort-v0.23 for complete, hourly, deterministic Apple
//! fixtures. Only the fixed policy in fixture.ts is supported.
use serde::{Deserialize, Serialize};
use std::{cmp::Ordering, f64::consts::PI};

mod details;
mod scoring;
#[cfg(target_arch = "wasm32")]
mod wasm;

const HOUR: f64 = 3_600_000.;
fn clamp(x: f64) -> f64 {
    x.clamp(0., 1.)
}
fn round(x: f64) -> f64 {
    (x * 100.).round() / 100.
}
fn tenth(x: f64) -> f64 {
    let x = x * 10.;
    (x.floor() + f64::from(x - x.floor() >= 0.5)) / 10.
}

// Order follows requiredWeatherFor in fixture.ts, followed by the two
// optional display series. Each tuple covers one continuous forecast hour.
// Air °C, wind m/s, bearing, gust m/s, rate, probability, cloud fraction,
// sky code, apparent °C and precipitation code.
#[derive(Serialize, Deserialize)]
struct Hour(f64, f64, f64, f64, f64, f64, f64, u8, f64, Option<u8>);

#[derive(Serialize, Deserialize)]
struct Site {
    coordinate: [f64; 2],
    sun: Vec<[f64; 2]>,
    hours: Vec<Hour>,
}

#[derive(Serialize, Deserialize)]
struct Leg {
    from: f64,
    to: f64,
    bearing: f64,
    site: usize,
    coordinate: [f64; 2],
    low: f64,
    high: f64,
}

#[derive(Serialize, Deserialize)]
struct Route {
    id: String,
    distance: f64,
    ascent: f64,
    legs: Vec<Leg>,
    sites: Vec<usize>,
}

#[derive(Serialize, Deserialize)]
pub struct Input {
    now: f64,
    midnight: Vec<f64>,
    sites: Vec<Site>,
    routes: Vec<Route>,
    speed: f64,
    step: f64,
    weights: [f64; 5],
    gust_limit: f64,
}

impl Input {
    fn hour(&self, t: f64) -> usize {
        ((t - self.midnight[0]) / HOUR).floor() as usize
    }
    fn at(&self, i: usize) -> f64 {
        self.midnight[0] + i as f64 * HOUR
    }
    fn temperature(&self, site: usize, t: f64, apparent: bool) -> f64 {
        let i = self.hour(t);
        let value = |j: usize| {
            let v = &self.sites[site].hours[j];
            if apparent {
                v.8
            } else {
                v.0
            }
        };
        let a = value(i);
        let offset = t - self.at(i);
        if offset == 0. {
            a
        } else {
            a + (value(i + 1) - a) * offset / HOUR
        }
    }
}

#[derive(Serialize)]
struct Score {
    start: u64,
    finish: u64,
    score: f64,
    weather: f64,
    priority: f64,
    meets: bool,
    factors: [f64; 7],
    lost: [f64; 7],
    assistance: [f64; 3],
    opportunity: [f64; 4],
}
impl Score {
    fn order(&self, b: &Self) -> Ordering {
        b.meets
            .cmp(&self.meets)
            .then_with(|| b.priority.total_cmp(&self.priority))
            .then_with(|| b.score.total_cmp(&self.score))
            .then_with(|| b.assistance[1].total_cmp(&self.assistance[1]))
            .then_with(|| self.start.cmp(&b.start))
    }
}

#[derive(Serialize)]
struct Search {
    id: String,
    day: usize,
    scores: Vec<Score>,
    rides: Vec<details::Ride>,
}

#[derive(Serialize)]
pub struct ResultSet {
    daily: Vec<Search>,
    ranking: Vec<(String, Vec<u64>)>,
}
fn search(input: &Input, index: usize) -> Search {
    let day = index / input.routes.len();
    let route = &input.routes[index % input.routes.len()];
    let duration = route.distance / (input.speed / 3.6) * 1000.;
    let anchor = input.midnight[day];
    let mut start = input.now.max(anchor);
    let mut end = anchor + 24. * HOUR;
    for &i in &route.sites {
        let [rise, set] = input.sites[i].sun[day];
        start = start.max(rise);
        end = end.min(set);
    }
    let mut t = anchor + ((start - anchor) / input.step).ceil() * input.step;
    let model = scoring::Model::new(input, route, duration);
    let mut results = Vec::new();
    while t + duration <= end {
        results.push(model.score(t));
        t += input.step;
    }
    results.sort_by(|a, b| a.0.order(&b.0));
    let mut rides = Vec::new();
    let mut scores = Vec::new();
    for (score, summary) in results {
        if rides.len() < 4 {
            rides.push(details::ride(&model, &score, summary));
        }
        scores.push(score);
    }
    Search {
        id: route.id.clone(),
        day,
        scores,
        rides,
    }
}

pub fn evaluate(input: &Input, threads: usize) -> ResultSet {
    let count = input.routes.len() * input.midnight.len();
    // Assign disjoint route-day ranges and keep the caller on the first one.
    // The three-route case can use at most three scoring threads.
    let mut daily: Vec<_> = (0..count).map(|_| None).collect();
    let run = |first: usize, slice: &mut [Option<Search>]| {
        for (i, item) in slice.iter_mut().enumerate() {
            *item = Some(search(input, first + i));
        }
    };
    if threads == 1 {
        run(0, &mut daily);
    } else {
        #[cfg(target_arch = "wasm32")]
        unreachable!();
        #[cfg(not(target_arch = "wasm32"))]
        std::thread::scope(|scope| {
            let width = count.div_ceil(threads);
            let mut chunks = daily.chunks_mut(width);
            let first = chunks.next().unwrap();
            for (i, chunk) in chunks.enumerate() {
                scope.spawn(move || run((i + 1) * width, chunk));
            }
            run(0, first);
        });
    }
    let daily: Vec<_> = daily.into_iter().map(Option::unwrap).collect();
    let mut routes = Vec::new();
    for (i, route) in input.routes.iter().enumerate() {
        let mut slots: Vec<_> = daily
            .iter()
            .skip(i)
            .step_by(input.routes.len())
            .flat_map(|r| r.scores.iter().take(4))
            .collect();
        slots.sort_by(|a, b| a.order(b));
        slots.truncate(4);
        routes.push((route.id.clone(), slots));
    }
    routes.sort_by(|a, b| a.1[0].order(b.1[0]).then_with(|| a.0.cmp(&b.0)));
    let ranking = routes
        .into_iter()
        .map(|(id, slots)| (id, slots.iter().map(|s| s.start).collect()))
        .collect();
    ResultSet { daily, ranking }
}

pub fn decode(bytes: &[u8]) -> Input {
    bincode::deserialize(bytes).unwrap()
}
pub fn encode(result: &ResultSet) -> Vec<u8> {
    serde_json::to_vec(result).unwrap()
}
