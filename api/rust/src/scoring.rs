//! One request-owned scorer per route and day. Forecasts cross the Wasm
//! boundary once per distinct site. All departures share identical sampling
//! and arithmetic. Only winners need detailed observations or counterfactuals.

mod availability;
mod chart;
mod comfort;
mod ranking;
mod weather;

use comfort::*;
use wasm_bindgen::prelude::*;
use weather::Site;

const MISSING: usize = 1;
const TOO_FAR: usize = 2;

struct Leg {
    site: i32,
    start: f64,
    midpoint: f64,
    end: f64,
    length: f64,
    bearing: f64,
    effective_min: f64,
    normal_sun: f64,
    adapt: bool,
    exclusions: Box<[[f64; 2]]>,
}

struct Weights {
    temperature: f64,
    wind: f64,
    dryness: f64,
    clear: f64,
    sunshine: f64,
    total: f64,
}

#[wasm_bindgen]
pub struct RideScorer {
    sites: Vec<Site>,
    legs: Vec<Leg>,
    weights: Weights,
    standards: ranking::Standards,
    temperature: Temperature,
    wind: Wind,
    prefer_tailwind: bool,
    intervals: f64,
    recent: f64,
    distance: f64,
    climb_share: f64,
    climb_comfort: f64,
    distance_share: f64,
    distance_comfort: f64,
}

#[wasm_bindgen]
impl RideScorer {
    // Internal numeric ABI. See scoring.ts for the matching encoder.
    #[wasm_bindgen(constructor)]
    pub fn new(profile: &[f64], mut geometry: &[f64]) -> Result<RideScorer, &'static str> {
        let &[t, w, d, c, s, min, max, high, intervals, recent, head, cross, gust, sensitivity, prefer_tailwind, distance, climb_share, climb_comfort, distance_share, distance_comfort, floor, maximum, max_gust, max_rate, max_probability, resolved, configured] =
            profile
        else {
            return Err("Invalid scoring profile");
        };
        let weights = Weights {
            temperature: t,
            wind: w,
            dryness: d,
            clear: c,
            sunshine: s,
            total: t + w + d + c + s,
        };
        let temperature = Temperature::new(min, max, high != 0.);
        let wind = Wind {
            head,
            cross,
            gust,
            sensitivity,
        };
        let mut legs = Vec::with_capacity(geometry.len() / 9);
        while !geometry.is_empty() {
            let (&[site, start, midpoint, end, length, bearing, normal, normal_sun, count], rest) =
                geometry
                    .split_first_chunk::<9>()
                    .ok_or("Invalid scoring leg")?;
            let (pairs, rest) = rest
                .split_at_checked((count as usize).saturating_mul(2))
                .ok_or("Invalid exclusion periods")?;
            let (exclusions, _) = pairs.as_chunks::<2>();
            legs.push(Leg {
                site: site as i32,
                start,
                midpoint,
                end,
                length,
                bearing,
                effective_min: min - temperature.adjustment(normal),
                normal_sun,
                adapt: !normal.is_nan() && !recent.is_nan() && t > 0.,
                exclusions: exclusions.into(),
            });
            geometry = rest;
        }
        Ok(Self {
            sites: Vec::new(),
            legs,
            weights,
            standards: ranking::Standards {
                minimum: floor,
                maximum,
                gust: max_gust,
                rate: max_rate,
                probability: max_probability,
                resolved: resolved != 0.,
                configured: configured != 0.,
            },
            temperature,
            wind,
            prefer_tailwind: prefer_tailwind != 0.,
            intervals,
            recent,
            distance,
            climb_share,
            climb_comfort,
            distance_share,
            distance_comfort,
        })
    }

    #[wasm_bindgen(js_name = addSite)]
    pub fn add_site(&mut self, data: &[f64]) -> Result<(), &'static str> {
        self.sites
            .push(Site::parse(data).ok_or("Invalid scoring forecast")?);
        Ok(())
    }

    pub fn rank(&self, departures: &[f64]) -> Vec<f64> {
        let mut output = Vec::with_capacity(departures.len() * 13);
        // Neighboring departures often hit the same instant and period.
        // Reuse the exact projection for that bearing, including gusts.
        let mut cache = vec![([f64::NAN; 4], Exposure::default()); self.legs.len()];
        for &departure in departures {
            self.evaluate::<false>(departure, &mut output, &mut cache);
        }
        output
    }

    pub fn evidence(&self, departure: f64) -> Vec<f64> {
        let mut output = Vec::with_capacity(23 + self.legs.len() * 20);
        self.evaluate::<true>(departure, &mut output, &mut []);
        output
    }
}

impl RideScorer {
    fn evaluate<const DETAILS: bool>(
        &self,
        departure: f64,
        output: &mut Vec<f64>,
        cache: &mut [([f64; 4], Exposure)],
    ) {
        let p = &self.weights;
        let t_share = p.temperature / p.total;
        let w_share = p.wind / p.total;
        let mut low = f64::INFINITY;
        let mut high = f64::NEG_INFINITY;
        let mut gust_max = f64::NEG_INFINITY;
        let mut rate_max = f64::NEG_INFINITY;
        let mut chance_max = f64::NEG_INFINITY;
        let mut nonwind = 0.;
        let mut worst = f64::INFINITY;
        let (mut wind, mut cold, mut adaptation, mut assistance) = (0., 0., 0., 0.);
        let (mut alignment, mut opposition, mut distance) = (0., 0., 0.);
        let mut previous = [f64::NAN; 4];
        let mut exposure = Exposure::default();
        let mut ideal_sum = [0.; 4];
        let mut ideal_worst = [f64::INFINITY; 4];
        let mut issues = Vec::new();
        let base = output.len();
        if DETAILS {
            output.resize(base + 23, 0.);
        }
        for (index, leg) in self.legs.iter().enumerate() {
            let at = departure + leg.midpoint;
            let failure = if leg.site < 0 {
                leg.site.unsigned_abs() as usize
            } else if leg.exclusions.iter().any(|&[a, b]| a <= at && at < b) {
                TOO_FAR
            } else {
                0
            };
            if failure != 0 {
                if !issues.contains(&failure) {
                    issues.push(failure);
                }
                continue;
            }
            let Some(sample) = self.sites.get(leg.site as usize).and_then(|site| {
                site.sample(departure + leg.start, at, departure + leg.end, p.clear > 0.)
            }) else {
                if !issues.contains(&MISSING) {
                    issues.push(MISSING);
                }
                continue;
            };
            // Continue sampling after the first failure for ordered diagnostics,
            // but no further comfort calculations are needed.
            if !issues.is_empty() {
                continue;
            }
            let gust = sample.gust * 3.6;
            let key = [leg.bearing, sample.speed, sample.direction, gust];
            if previous != key {
                previous = key;
                if !DETAILS && cache[index].0 == key {
                    exposure = cache[index].1;
                } else {
                    exposure =
                        self.wind
                            .project(leg.bearing, sample.speed * 3.6, sample.direction, gust);
                    if !DETAILS {
                        cache[index] = (key, exposure);
                    }
                }
            }
            let thermal = self.temperature.evaluate(sample.air, leg.effective_min);
            // Legacy high sensitivity already charges an extra cold loss.
            let loss = if leg.adapt {
                (cooling_loss(
                    sample.air,
                    self.recent,
                    leg.effective_min,
                    self.temperature.max,
                    t_share,
                ) - thermal.extra * t_share)
                    .max(0.)
            } else {
                0.
            };
            let dry = 1. - unit(0.8 * sample.probability + 0.2 * unit(sample.rate / 2.));
            let clear = if p.clear > 0. { 1. - sample.cloud } else { 0. };
            let sun = if p.sunshine > 0. {
                sunshine_comfort(sample.sky, self.intervals, leg.normal_sun)
            } else {
                f64::NAN
            };
            // Unknown sky contributes neutrally and remains unknown in evidence.
            let sunny = if sun.is_nan() { 0.5 } else { sun };
            let comfort = (p.temperature * thermal.blend
                + p.dryness * dry
                + p.clear * clear
                + p.sunshine * sunny)
                / p.total;

            let length = leg.length;
            low = low.min(sample.min[0]);
            high = high.max(sample.max[0]);
            gust_max = gust_max.max(gust);
            rate_max = rate_max.max(sample.rate);
            chance_max = chance_max.max(sample.probability);
            nonwind += comfort * length;
            worst = worst.min(comfort);
            wind += exposure.comfort * length;
            cold += thermal.cold * length;
            adaptation += loss * length;
            assistance += exposure.assistance * length;
            alignment += length * unit((exposure.assistance * 8.) / 3.);
            opposition += length * unit((exposure.head - 5.) / 8.);
            distance += length;
            if DETAILS {
                let display = if loss > 0. {
                    unit(thermal.comfort - loss / t_share)
                } else {
                    thermal.comfort
                };
                output.extend_from_slice(&[
                    sample.air,
                    sample.min[0],
                    sample.min[1],
                    sample.max[0],
                    sample.max[1],
                    sample.speed * 3.6,
                    sample.direction,
                    sample.cloud,
                    sample.sky,
                    sun,
                    exposure.head,
                    exposure.cross,
                    gust,
                    exposure.adverse,
                    exposure.assistance,
                    sample.probability,
                    sample.rate,
                    display,
                    leg.effective_min,
                    dry,
                ]);
                // Counterfactuals are not additive: restore only one factor at
                // a time, then reapply the other preferences and the heat cap.
                for (i, (weight, value)) in [
                    (p.temperature, thermal.blend),
                    (p.dryness, dry),
                    (p.clear, clear),
                    (p.sunshine, sunny),
                ]
                .into_iter()
                .enumerate()
                {
                    let adjusted = comfort + weight / p.total * (1. - value);
                    ideal_sum[i] += adjusted * length;
                    ideal_worst[i] = ideal_worst[i].min(adjusted);
                }
            }
        }
        if !issues.is_empty() || self.legs.is_empty() {
            output.truncate(base);
            output.push(if issues.is_empty() {
                -1.
            } else {
                issues.len() as f64
            });
            output.extend(issues.into_iter().map(|id| id as f64));
            return;
        }

        let adaptation = adaptation / self.distance;
        let cold = t_share * (cold / self.distance) + adaptation;
        let mean_wind = wind / self.distance;
        let blend = |sum: f64, worst: f64, wind: f64, loss: f64| {
            100. * (0.75 * (sum / self.distance) + 0.25 * worst + w_share * wind - loss)
        };
        let unassisted = blend(nonwind, worst, mean_wind, cold);
        let benefit = if self.prefer_tailwind {
            100. * w_share * wind_assistance_benefit(assistance / self.distance)
        } else {
            0.
        };
        let raw = (unassisted + benefit) / 100.;
        let weather = 100. * unit(raw);
        let weather_share = 1. - self.climb_share - self.distance_share;
        let ceiling = heat_ceiling(high);
        let combine = |weather: f64, climbing: f64, distance: f64, cap: f64| {
            cap.min(
                weather_share * weather
                    + self.climb_share * 100. * climbing
                    + self.distance_share * 100. * distance,
            )
        };
        let score = |value, cap| combine(value, self.climb_comfort, self.distance_comfort, cap);
        let summary = [
            0.,
            low,
            high,
            gust_max,
            rate_max,
            chance_max,
            score(weather, ceiling),
            weather,
            weather_share * benefit,
            distance,
            alignment,
            opposition,
            self.standards
                .assess(low, high, gust_max, rate_max, chance_max),
        ];
        if DETAILS {
            let improved = |value: f64, cap| score(100. * unit((value + benefit) / 100.), cap);
            let ideal = |i: usize| {
                let ideal_temperature = i == 0;
                improved(
                    blend(
                        ideal_sum[i],
                        ideal_worst[i],
                        mean_wind,
                        if ideal_temperature { 0. } else { cold },
                    ),
                    if ideal_temperature { 100. } else { ceiling },
                )
            };
            output[base..base + 13].copy_from_slice(&summary);
            output[base + 13..base + 23].copy_from_slice(&[
                mean_wind,
                score(100. * unit(raw + adaptation), ceiling),
                score(100. * unit(unassisted / 100.), ceiling),
                ideal(0),
                improved(blend(nonwind, worst, 1., cold), ceiling),
                ideal(1),
                ideal(2),
                ideal(3),
                combine(weather, 1., self.distance_comfort, ceiling),
                combine(weather, self.climb_comfort, 1., ceiling),
            ]);
        } else {
            output.extend_from_slice(&summary);
        }
    }
}
