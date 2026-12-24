use super::*;
use details::{summary, Summary};

pub(super) struct Model<'a> {
    pub input: &'a Input,
    pub route: &'a Route,
    pub duration: f64,
    directionality: f64,
    climbing: f64,
    distance: f64,
    total: f64,
}
pub(super) struct Row {
    pub at: f64,
    pub from: f64,
    pub to: f64,
    pub length: f64,
    pub low: f64,
    pub high: f64,
    pub speed: f64,
    pub direction: f64,
    pub head: f64,
    pub cross: f64,
    pub gust: f64,
    pub adverse: f64,
    pub cloud: f64,
    pub sky: u8,
    pub rain: bool,
    pub probability: f64,
    pub rate: f64,
    factors: [f64; 5],
    blend: f64,
    penalty: f64,
    nonwind: f64,
    assistance: f64,
}

fn distance_km([a, b]: [f64; 2], [c, d]: [f64; 2]) -> f64 {
    let h = ((c - a).to_radians() / 2.).sin().powi(2)
        + a.to_radians().cos() * c.to_radians().cos() * ((d - b).to_radians() / 2.).sin().powi(2);
    12742. * clamp(h).sqrt().asin()
}
fn thermal(c: f64) -> (f64, f64, f64) {
    // High cold sensitivity, comfort range 16 to 24 °C.
    let loss = |x: f64| x / 10. + (x - 6.).max(0.).powi(2) / 400.;
    let deficit = (16. - c).max(0.);
    let cold = loss(deficit) + 0.8 * (1. - (-deficit / 1.2).exp());
    let hot = loss((c - 24.).max(0.));
    (clamp(1. - (cold / 1.8).max(hot)), 1. - hot, cold)
}
fn wind(head: f64, cross: f64, gust: f64) -> (f64, f64) {
    let speed = head.hypot(cross);
    let adverse = gust
        * if speed > 0. {
            head.max(0.).hypot(cross) / speed
        } else {
            1.
        };
    let h = 0.15 * clamp((head - 5.) / 10.) + 0.45 * clamp((head - 15.) / 20.);
    let c = 0.15 * clamp((cross - 5.) / 15.) + 0.35 * clamp((cross - 20.) / 20.).powf(1.5);
    let g = 0.08 * clamp((adverse - 10.) / 25.) + 0.3 * clamp((adverse - 35.) / 40.);
    (1. - clamp(h + c + g), adverse)
}

impl<'a> Model<'a> {
    pub fn new(input: &'a Input, route: &'a Route, duration: f64) -> Self {
        let (mut north, mut east) = (0., 0.);
        for l in &route.legs {
            assert!(distance_km(l.coordinate, input.sites[l.site].coordinate) <= 10.);
            let angle = l.bearing * PI / 180.;
            north += (l.to - l.from) * angle.cos();
            east += (l.to - l.from) * angle.sin();
        }
        let km = route.distance / 1000.;
        Self {
            input,
            route,
            duration,
            directionality: clamp((north.hypot(east) / route.distance - 0.2) / 0.3),
            climbing: 1. - clamp(route.ascent / (km * 20.)),
            distance: if km < 80. {
                km / 80.
            } else {
                clamp(1. - (km - 120.) / 120.)
            },
            total: input.weights.iter().sum(),
        }
    }
    pub fn rows(&self, start: f64) -> Vec<Row> {
        let input = self.input;
        let distance = self.route.distance;
        self.route
            .legs
            .iter()
            .map(|l| {
                let at = start + self.duration * (l.from + l.to) / (2. * distance);
                let a = start + self.duration * l.from / distance;
                let b = start + self.duration * l.to / distance;
                let temp = |t| input.temperature(l.site, t, false);
                let (ta, tb) = (temp(a), temp(b));
                let (mut low, mut high) = (ta.min(tb), ta.max(tb));
                for i in input.hour(a) + 1..=input.hour(b) {
                    let v = input.sites[l.site].hours[i].0;
                    low = low.min(v);
                    high = high.max(v);
                }
                let series = &input.sites[l.site].hours;
                let i = input.hour(at);
                let Hour(_, _, _, gust, rate, probability, cloud, _, _, _) = series[i];
                let nearest = i + usize::from(at - input.at(i) > HOUR / 2.);
                let Hour(_, speed, direction, _, _, _, _, sky, _, kind) = series[nearest];
                let gust = gust * 3.6;
                let speed = speed * 3.6;
                let angle = (direction - l.bearing) * PI / 180.;
                let head = speed * angle.cos();
                let cross = (speed * angle.sin()).abs();
                let (wind, adverse) = wind(head, cross, gust);
                let (temperature, blend, penalty) = thermal(temp(at));
                let dryness = 1. - clamp(0.8 * probability + 0.2 * clamp(rate / 2.));
                let clear = 1. - cloud;
                let sunshine = match sky {
                    1 => 1.,
                    2 => 0.7,
                    _ => 0.,
                };
                let [t, _, d, c, s] = input.weights;
                let nonwind = (t * blend + d * dryness + c * clear + s * sunshine) / self.total;
                Row {
                    at,
                    from: l.from,
                    to: l.to,
                    length: l.to - l.from,
                    low,
                    high,
                    speed,
                    direction,
                    head,
                    cross,
                    gust,
                    adverse,
                    cloud,
                    sky,
                    rain: kind == Some(5),
                    probability,
                    rate,
                    factors: [temperature, wind, dryness, clear, sunshine],
                    blend,
                    penalty,
                    nonwind,
                    assistance: clamp((-head - 5.) / 8.),
                }
            })
            .collect()
    }

    pub fn score(&self, start: f64) -> (Score, Summary) {
        let rows = self.rows(start);
        let distance = self.route.distance;
        let mean =
            |f: &dyn Fn(&Row) -> f64| rows.iter().map(|r| f(r) * r.length).sum::<f64>() / distance;
        let w = self.input.weights.map(|v| v / self.total);
        let mut factors = [0.; 7];
        for (i, f) in factors[..5].iter_mut().enumerate() {
            *f = mean(&|r| r.factors[i]);
        }
        factors[5] = self.climbing;
        factors[6] = self.distance;
        let max = rows
            .iter()
            .map(|r| r.high)
            .fold(f64::NEG_INFINITY, f64::max);
        let ceiling = 100. / (1. + ((max - 35.).max(0.) / 5.).powi(2));
        let cold = w[0] * mean(&|r| r.penalty);
        let bonus = 100. * w[1] * (0.1 * mean(&|r| r.assistance));
        // Baseline plus the five independent ideal-weather counterfactuals.
        let unassisted = |ideal: Option<usize>| {
            let (mut sum, mut worst) = (0., f64::INFINITY);
            for r in &rows {
                let v = r.nonwind
                    + match ideal {
                        None | Some(1) => 0.,
                        Some(0) => w[0] * (1. - r.blend),
                        Some(k) => w[k] * (1. - r.factors[k]),
                    };
                sum += v * r.length;
                worst = worst.min(v);
            }
            let wind = if ideal == Some(1) { 1. } else { factors[1] };
            let loss = if ideal == Some(0) { 0. } else { cold };
            100. * (0.75 * (sum / distance) + 0.25 * worst + w[1] * wind - loss)
        };
        let weather = |base: f64| 100. * clamp((base + bonus) / 100.);
        let combined = |value: f64, ideal: Option<usize>| {
            let climb = if ideal == Some(5) { 1. } else { self.climbing };
            let length = if ideal == Some(6) { 1. } else { self.distance };
            let limit = if ideal == Some(0) { 100. } else { ceiling };
            limit.min(0.8 * value + 10. * climb + 10. * length)
        };
        let base = unassisted(None);
        let score = combined(weather(base), None);
        let lost = std::array::from_fn(|i| {
            let v = if i < 5 { unassisted(Some(i)) } else { base };
            round((combined(weather(v), Some(i)) - score).max(0.))
        });
        let mut display = factors.map(|v| round(100. * v));
        display[0] = round((100. * factors[0]).min(ceiling));
        let alignment = mean(&|r| clamp(r.assistance * 8. / 3.));
        let opposition = mean(&|r| clamp((r.head - 5.) / 8.));
        let priority = round(
            5. * self.directionality
                * alignment
                * clamp((alignment - 0.5) / 0.1)
                * clamp((0.3 - opposition) / 0.2),
        );
        let potential = round(0.8 * bonus);
        let applied = round(score - combined(100. * clamp(base / 100.), None));
        let useful = round(mean(&|r| f64::from(r.assistance > 0.)));
        let meets = rows.iter().all(|r| r.gust <= self.input.gust_limit);
        let result = Score {
            start: start as u64,
            finish: (start + self.duration) as u64,
            score: round(score),
            weather: round(weather(base)),
            priority: round(round(score) + priority),
            meets,
            factors: display,
            lost,
            assistance: [useful, potential, applied],
            opportunity: [
                round(self.directionality),
                round(alignment),
                round(opposition),
                priority,
            ],
        };
        (result, summary(self, &rows, start))
    }
}
