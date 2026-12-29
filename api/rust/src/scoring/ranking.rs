//! All ordering uses the same five keys, after score rounding and independent
//! history/road deductions. Keep the large evidence objects in JS and return
//! stable indices into them. Dates are canonical UTC instants in milliseconds.

use std::cmp::Ordering;
use wasm_bindgen::prelude::*;

pub(super) const UNCONFIGURED: f64 = 0.;
pub(super) const MEETS: f64 = 1.;
pub(super) const BELOW: f64 = 2.;
pub(super) const UNKNOWN: f64 = 3.;

pub(super) struct Standards {
    pub minimum: f64,
    pub maximum: f64,
    pub gust: f64,
    pub rate: f64,
    pub probability: f64,
    pub resolved: bool,
    pub configured: bool,
}

impl Standards {
    pub fn assess(&self, low: f64, high: f64, gust: f64, rate: f64, probability: f64) -> f64 {
        // A known failure is conclusive even if the month's floor is missing.
        if low < self.minimum
            || high > self.maximum
            || gust > self.gust
            || rate > self.rate
            || probability > self.probability
        {
            BELOW
        } else if !self.resolved {
            UNKNOWN
        } else if self.configured {
            MEETS
        } else {
            UNCONFIGURED
        }
    }
}

fn ascending(a: f64, b: f64) -> Ordering {
    a.partial_cmp(&b).unwrap_or(Ordering::Equal)
}

// A positive tailwind opportunity can change priority without changing
// comfort. Compare potential assistance only after displayed scores tie.
fn compare(a: &[f64], b: &[f64]) -> Ordering {
    (b[0] == MEETS)
        .cmp(&(a[0] == MEETS))
        .then_with(|| ascending(b[1], a[1]))
        .then_with(|| ascending(b[2], a[2]))
        .then_with(|| ascending(b[3], a[3]))
        .then_with(|| ascending(a[4], b[4]))
}

fn partial(score_a: f64, time_a: f64, score_b: f64, time_b: f64) -> Ordering {
    ascending(score_b, score_a).then_with(|| ascending(time_a, time_b))
}

#[wasm_bindgen(js_name = compareDepartures)]
pub fn compare_departures(pair: &[f64]) -> Result<i32, &'static str> {
    if pair.len() != 10 {
        return Err("Invalid departure pair");
    }
    Ok(compare(&pair[..5], &pair[5..]) as i32)
}

#[wasm_bindgen(js_name = rankDepartures)]
pub fn rank_departures(
    input: &[f64],
    missing_elevation: bool,
    roads: bool,
) -> Result<Vec<u32>, &'static str> {
    let (rows, rem) = input.as_chunks::<7>();
    if !rem.is_empty() {
        return Err("Invalid departure ranking keys");
    }
    let mut indices: Vec<u32> = (0..rows.len() as u32).collect();
    indices.sort_by(|&a, &b| compare(&rows[a as usize], &rows[b as usize]));
    // Unknown elevation admits only a diagnostic weather winner. Keep all
    // candidates for weather coverage counts, but no scored departures.
    if missing_elevation {
        let best = indices.iter().min_by(|&&a, &&b| {
            let (x, y) = (&rows[a as usize], &rows[b as usize]);
            partial(x[5], x[4], y[5], y[4])
        });
        return Ok(vec![0, best.map_or(0, |&i| i + 1)]);
    }
    let unknown = rows.iter().filter(|row| row[0] == UNKNOWN).count();
    let mut out = Vec::with_capacity(2 + rows.len());
    out.extend_from_slice(&[unknown as u32, 0]);
    out.extend_from_slice(&indices);
    if roads {
        indices.retain(|&i| {
            let row = &rows[i as usize];
            (row[0] == MEETS || row[0] == UNCONFIGURED) && row[6] < 0.1
        });
        indices.sort_by(|&a, &b| ascending(rows[a as usize][4], rows[b as usize][4]));
        out.extend_from_slice(&indices);
    }
    Ok(out)
}

#[wasm_bindgen(js_name = rankRoutes)]
pub fn rank_routes(input: &[f64]) -> Result<Vec<u32>, &'static str> {
    let (rows, rem) = input.as_chunks::<5>();
    if !rem.is_empty() {
        return Err("Invalid route ranking keys");
    }
    let mut indices: Vec<u32> = (0..rows.len() as u32).collect();
    // The caller supplies locale order of route IDs. Stable sort preserves
    // that order when all candidate keys (including departure) tie.
    indices.sort_by(|&a, &b| compare(&rows[a as usize], &rows[b as usize]));
    Ok(indices)
}

#[wasm_bindgen(js_name = standardsOutcome)]
pub fn standards_outcome(input: &[f64], configured: bool) -> Result<u32, &'static str> {
    if !configured {
        return Ok(0);
    }
    let (routes, rem) = input.as_chunks::<3>();
    if !rem.is_empty() {
        return Err("Invalid standards outcomes");
    }
    let mut unknown = false;
    let mut feasible = false;
    for &[missing, unresolved, best] in routes {
        if best == MEETS {
            return Ok(1);
        }
        unknown |= missing > 0. || unresolved > 0.;
        feasible |= best >= 0.;
    }
    Ok(if unknown {
        2
    } else if feasible {
        3
    } else {
        4
    })
}

// One group contains all daily results for a given route. Select its best
// four complete departures across dates and sum all five coverage counts.
// When no complete ride is available, prefer the most informative diagnosis.
#[wasm_bindgen(js_name = mergeRouteDays)]
pub fn merge_route_days(days: &[f64], keys: &[f64]) -> Result<Vec<u32>, &'static str> {
    let (variants, rem) = days.as_chunks::<9>();
    let (candidates, extra) = keys.as_chunks::<5>();
    if variants.is_empty() || !rem.is_empty() || !extra.is_empty() {
        return Err("Invalid route-day group");
    }
    let mut order: Vec<u32> = (0..candidates.len() as u32).collect();
    order.sort_by(|&a, &b| compare(&candidates[a as usize], &candidates[b as usize]));
    let best = order.first().map(|&i| candidates[i as usize][4]);
    let mut selected = None;
    let mut diagnostic: Option<usize> = None;
    let mut unassessable = None;
    let mut totals = [0_u32; 5];
    for (i, row) in variants.iter().enumerate() {
        let [departure, score, time, unavailable, ..] = *row;
        if selected.is_none() && Some(departure) == best {
            selected = Some(i);
        }
        if !score.is_nan()
            && diagnostic.is_none_or(|previous| {
                let previous = &variants[previous];
                partial(score, time, previous[1], previous[2]).is_lt()
            })
        {
            diagnostic = Some(i);
        }
        if unavailable != 0. {
            unassessable.get_or_insert(i);
        }
        for (total, &count) in totals.iter_mut().zip(&row[4..]) {
            *total += count as u32;
        }
    }
    let mut out = Vec::with_capacity(10);
    out.push(selected.or(diagnostic).or(unassessable).unwrap_or(0) as u32);
    out.extend_from_slice(&totals);
    out.extend(order.into_iter().take(4));
    Ok(out)
}

// These scores are nonnegative. Round only at the original display and
// road-deduction boundaries, including when the road penalty is exactly zero.
fn hundredths(value: f64) -> f64 {
    (value * 100.).round() / 100.
}

#[wasm_bindgen(js_name = afterDeductions)]
pub fn after_deductions(base: f64, recent: f64, road: f64) -> f64 {
    let after_history = (base - recent).max(0.);
    if road.is_nan() {
        after_history
    } else {
        (hundredths(after_history) - road).max(0.)
    }
}

// Prioritisation is opt-in independently of the wind comfort weight. A
// majority must benefit. Taper the opportunity as opposing exposure grows.
#[wasm_bindgen(js_name = tailwindPriority)]
pub fn tailwind_priority(directionality: f64, alignment: f64, opposition: f64) -> f64 {
    let consistency = super::comfort::unit((alignment - 0.5) / 0.1);
    let opposing_limit = super::comfort::unit((0.3 - opposition) / 0.2);
    hundredths(5. * directionality * alignment * consistency * opposing_limit)
}

#[wasm_bindgen(js_name = recommendationPriority)]
pub fn recommendation_priority(score: f64, bonus: f64) -> f64 {
    hundredths(hundredths(score) + bonus)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn history_precedes_rounding_and_optional_road_penalty() {
        assert_eq!(after_deductions(7.123, 0., f64::NAN), 7.123);
        assert_eq!(after_deductions(7.125, 1., 1.), 5.13);
        assert_eq!(after_deductions(7.125, 2., 9.), 0.);
        assert_eq!(recommendation_priority(7.125, 0.12), 7.25);
        assert_eq!(tailwind_priority(1., 1., 0.3), 0.);
    }
    #[test]
    fn cold_floor_missing_does_not_hide_a_gust_failure() {
        let limits = Standards {
            minimum: f64::NEG_INFINITY,
            maximum: 50.,
            gust: 25.,
            rate: 2.,
            probability: 1.,
            resolved: false,
            configured: true,
        };
        assert_eq!(limits.assess(8., 18., 25., 1., 0.5), UNKNOWN);
        assert_eq!(limits.assess(8., 18., 25.000_001, 1., 0.5), BELOW);
    }
    #[test]
    fn rank_after_rounding_keeps_standards_and_dry_options_distinct() {
        let rows = [
            [BELOW, 95., 95., 0., 3., 95., 0.],
            [MEETS, 80., 76., 0., 2., 76., 0.09],
            [MEETS, 80., 80., 0., 1., 80., 0.10],
            [UNKNOWN, 84., 84., 0., 4., 84., 0.],
        ];
        assert_eq!(
            rank_departures(rows.as_flattened(), false, true).unwrap(),
            [1, 0, 2, 1, 0, 3, 1]
        );
        assert_eq!(
            rank_departures(rows.as_flattened(), true, true).unwrap(),
            [0, 1]
        );
    }
    #[test]
    fn grouping_selects_a_later_diagnostic_and_preserves_counts() {
        let n = f64::NAN;
        let days = [
            [n, n, n, 1., 4., 0., 4., 0., 0.],
            [n, 90., 4., 1., 6., 0., 6., 0., 4.],
        ];
        assert_eq!(
            merge_route_days(days.as_flattened(), &[]).unwrap(),
            [1, 10, 0, 10, 0, 4]
        );
    }
}
