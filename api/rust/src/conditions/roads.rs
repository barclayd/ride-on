use wasm_bindgen::prelude::*;

const HOUR: f64 = 3_600_000.;
const UNKNOWN: u16 = 0;
const DRY: u16 = 1;
const DAMP: u16 = 2;
const WET: u16 = 3;
const STALE: f64 = 1.;
const GAP: f64 = 2.;
const FREEZE: f64 = 3.;
const OVERLAP: f64 = 4.;

#[wasm_bindgen(js_name=roadDrying)]
pub fn drying(sun: f64, temperature: f64, cloud: f64, humidity: f64, wind: f64) -> f64 {
    let warmth = ((temperature + 5.) / 25.).clamp(0., 1.5);
    0.3 * sun * (1. - 0.85 * cloud) + 0.1 * warmth * (1. - humidity) * (1. + (wind / 12.).min(2.))
}

fn classify(index: f64) -> u16 {
    if index >= 0.18 {
        WET
    } else if index >= 0.04 {
        DAMP
    } else {
        DRY
    }
}

fn rain(row: &[f64]) -> f64 {
    if row[0] == 1. {
        row[1]
    } else {
        0.
    }
}

fn agree(a: u16, b: u16) -> u16 {
    if a == b {
        a
    } else {
        UNKNOWN
    }
}

/// Dense input rows start 24 hours before track history so the trailing
/// rain accumulator can subtract exactly the same hours as the live model.
/// Each row is [presence, rain, temperature, dew point, humidity, solar,
/// cloud, wind]. Presence is zero for a gap and two for wintry conditions.
#[wasm_bindgen(js_name=roadStates)]
pub fn states(
    hours: &[f64],
    history: usize,
    recent: usize,
    stale: bool,
    film_factor: f64,
    track_factor: f64,
) -> Result<Vec<f64>, &'static str> {
    const WIDTH: usize = 8;
    let n = hours.len() / WIDTH;
    if !hours.len().is_multiple_of(WIDTH)
        || recent == 0
        || recent > history
        || n < 25
        || history > n - 25
    {
        return Err("Invalid road history");
    }
    let at = |i: usize| &hours[i * WIDTH..(i + 1) * WIDTH];
    let base = history + 24;
    let mut snapshots = Vec::with_capacity((n - base) * 7);
    let (mut film, mut stored, mut amount, mut rate) = (0_f64, 0_f64, 0_f64, 0_f64);
    let (mut last_gap, mut last_freeze, mut dry) = (0, None, 0);
    for end in 25..n {
        let row = at(end - 1);
        let added = rain(row);
        dry = if row[0] != 1. || added > 0. {
            0
        } else {
            (dry + 1).min(recent)
        };
        if row[0] == 0. {
            last_gap = end;
        } else {
            if row[0] == 2. {
                last_freeze = Some(end);
            }
            rate = drying(row[5], row[2], row[6], row[4], row[7]);
            // Add completed rainfall last so a late shower can still wet a sunny road.
            if end > base - recent {
                film = ((film * film_factor - rate).max(0.) + added).min(0.5);
            }
            stored = ((stored * track_factor - 0.8 * rate).max(0.) + added).min(60.);
        }
        amount += added - rain(at(end - 25));
        if end < base {
            continue;
        }
        let arrival = at(end);
        let dew = arrival[0] != 0. && arrival[2] - arrival[3] <= 1. && arrival[4] >= 0.93;
        let surface = film.max(if dew { 0.05 } else { 0. });
        let paved = classify(surface);
        let granular = classify(surface + 0.012 * stored);
        let soft = classify(surface + 0.03 * stored);
        let reason = if stale {
            STALE
        } else if arrival[0] == 0. || last_gap > base - recent {
            GAP
        } else if last_freeze.is_some_and(|i| end - i < 72) || arrival[0] == 2. {
            FREEZE
        } else if arrival[1] > 0. {
            OVERLAP
        } else {
            0.
        };
        let track_gap = last_gap > 24;
        // Two bits per surface. Unknown means any possible material could
        // disagree. Unspecified unpaved material excludes the paved scenario.
        let codes = if reason != 0. {
            0
        } else if track_gap {
            paved
        } else {
            paved
                | (granular << 2)
                | (soft << 4)
                | (agree(paved, soft) << 6)
                | (agree(granular, soft) << 8)
        };
        snapshots.extend_from_slice(&[
            f64::from(codes),
            amount.max(0.),
            dry as f64,
            rate,
            f64::from(dew),
            reason,
            f64::from(track_gap),
        ]);
    }
    Ok(snapshots)
}

#[wasm_bindgen(js_name=roadPenalty)]
pub fn penalty(cycling: f64, wet: f64, damp: f64, longest: f64) -> f64 {
    let exposure = (wet + 0.25 * damp) / cycling;
    let volume = (exposure + (exposure - 0.6).max(0.)).min(1.);
    ((8. * volume + 2. * (longest / 3000.).min(1.)) * 100.).round() / 100.
}

/// Ranking needs four distances and a penalty only. Every departure reuses
/// precomputed midpoint offsets and one 16-bit condition per cell-hour.
#[wasm_bindgen(js_name=roadExposure)]
pub fn exposure(
    parts: &[f64],
    cells: &[u16],
    span: usize,
    base: f64,
    departure: f64,
) -> Result<Vec<f64>, &'static str> {
    if !parts.len().is_multiple_of(5) {
        return Err("Invalid road sections");
    }
    let mut distances = [0.; 4];
    let (mut start, mut end, mut longest, mut total) = (0., -1., 0_f64, 0.);
    for part in parts.chunks_exact(5) {
        let from = part[0];
        let to = part[1];
        let index = ((departure + part[2]) / HOUR).floor() - base;
        let condition = if part[3] < 0. || index < 0. || index >= span as f64 {
            UNKNOWN
        } else {
            let offset = (part[3] as usize).saturating_add(index as usize);
            (cells.get(offset).copied().unwrap_or(0) >> (part[4] as u32).min(8)) & 3
        };
        let metres = to - from;
        total += metres;
        distances[condition as usize] += metres;
        if condition == WET {
            if end != from {
                start = from;
            }
            end = to;
            longest = longest.max(end - start);
        } else {
            end = -1.;
        }
    }
    let [unknown, dry, damp, wet] = distances;
    let points = if total > 0. && unknown == 0. {
        penalty(total, wet, damp, longest)
    } else {
        f64::NAN
    };
    Ok(vec![unknown, dry, damp, wet, points])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn missing_weather_never_costs_points() {
        let parts = [0., 1000., 0., 0., 0., 1000., 2000., HOUR, 0., 2.];
        let cells = [WET, DAMP << 2];
        assert_eq!(
            exposure(&parts, &cells, 2, 0., 0.).unwrap(),
            [0., 0., 1000., 1000., 5.87]
        );
        assert!(exposure(&parts, &cells, 2, 0., HOUR).unwrap()[4].is_nan());
    }
    #[test]
    fn arrival_rain_is_never_completed_rain() {
        let mut hours = vec![0.; 26 * 8];
        hours[24 * 8] = 1.;
        hours[25 * 8] = 1.;
        hours[25 * 8 + 1] = 2.;
        let result = states(&hours, 1, 1, false, 1., 1.).unwrap();
        assert_eq!(result[1], 0.);
        assert_eq!(result[5], OVERLAP);
        assert_eq!(result[0], 0.);
    }
}
