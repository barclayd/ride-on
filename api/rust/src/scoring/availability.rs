//! Roll up essential forecast coverage for feasible routes, independent of
//! rider scores, climbing data and optional sky descriptors.
use wasm_bindgen::prelude::*;

#[wasm_bindgen(js_name = dayAvailability)]
pub fn day_availability(
    mut windows: &[f64],
    has_forecasts: bool,
    provider_available: bool,
    last_evidence: f64,
) -> Result<Vec<f64>, &'static str> {
    let mut sunrise = f64::NEG_INFINITY;
    let mut sunset = f64::INFINITY;
    let mut first_needed = f64::INFINITY;
    let mut until = f64::INFINITY;
    let mut has_window = false;
    let mut feasible = false;
    let mut any = false;
    let mut full = true;
    let mut prefix = true;
    while !windows.is_empty() {
        let (&[rise, set, start, end, departures, count], rest) = windows
            .split_first_chunk::<6>()
            .ok_or("Invalid forecast window")?;
        let (intervals, rest) = rest
            .split_at_checked((count as usize).saturating_mul(2))
            .ok_or("Invalid forecast intervals")?;
        windows = rest;
        sunrise = sunrise.max(rise);
        sunset = sunset.min(set);
        if !start.is_finite() {
            continue;
        }
        has_window = true;
        if departures == 0. {
            continue;
        }
        feasible = true;
        first_needed = first_needed.min(start);
        any |= !intervals.is_empty();
        let (intervals, _) = intervals.as_chunks::<2>();
        let covered = intervals.iter().fold(0., |sum, &[a, b]| sum + b - a);
        full &= end > start && covered == end - start;
        // A cutoff requires a single contiguous prefix on every feasible route.
        if intervals.len() == 1 && intervals[0][0] == start {
            until = until.min(intervals[0][1]);
        } else {
            prefix = false;
        }
    }
    let reason = if feasible && full {
        0.
    } else if any {
        1.
    } else if !feasible {
        if has_window {
            2.
        } else {
            3.
        }
    } else if !has_forecasts {
        4.
    } else if !provider_available {
        5.
    } else if last_evidence.is_finite() && last_evidence <= first_needed {
        6.
    } else {
        7.
    };
    if reason != 1. || !prefix {
        until = f64::NAN;
    }
    Ok(vec![reason, until, sunrise, sunset])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn prefix_requires_contiguous_coverage_for_every_feasible_route() {
        let mut windows = vec![
            0., 100., 10., 90., 2., 1., 10., 80., 5., 95., 20., 70., 3., 1., 20., 60.,
        ];
        assert_eq!(
            day_availability(&windows, true, true, 100.).unwrap(),
            [1., 60., 5., 95.]
        );
        windows[14] = 21.;
        assert!(day_availability(&windows, true, true, 100.).unwrap()[1].is_nan());
    }
    #[test]
    fn expired_evidence_is_distinct_from_provider_outage() {
        let window = [0., 100., 10., 90., 2., 0.];
        assert_eq!(day_availability(&window, true, true, 10.).unwrap()[0], 6.);
        assert_eq!(day_availability(&window, true, false, 10.).unwrap()[0], 5.);
        assert_eq!(day_availability(&window, false, false, 10.).unwrap()[0], 4.);
    }
}
