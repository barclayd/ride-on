use wasm_bindgen::prelude::*;

const COMPLETE: u8 = 1;
const FORECAST: u8 = 2;
const STALE: u8 = 4;
const FUTURE: u8 = 8;
const FREEZE: u8 = 16;
const SNOW: u8 = 32;

/// Dense hourly rows [rain, ET0, flags] from the start of history. Only
/// snapshots on or after the issue hour cross back into the Worker.
#[wasm_bindgen(js_name=groundTimeline)]
pub fn timeline(hours: &[f64], model: &[f64]) -> Result<Vec<f64>, &'static str> {
    let &[history, capacity, lookback, lo, lc, le, mid, mc, me, hi, hc, he] = model else {
        return Err("Invalid ground model");
    };
    let history = history as usize;
    if !hours.len().is_multiple_of(3) || history == 0 || !capacity.is_finite() || capacity <= 0. {
        return Err("Invalid ground timeline");
    }
    let rows = (hours.len() / 3 + 1).saturating_sub(history);
    let mut result = Vec::with_capacity(rows * 11);
    let mut water = [lo, mid, hi];
    let retention = [lc, mc, hc];
    let et = [le, me, he];
    let (mut complete, mut forecast, mut stale, mut future) = (0u32, 0u32, 0u32, 0u32);
    let mut freeze = None;
    let mut snow = false;
    for (i, row) in hours.chunks_exact(3).enumerate() {
        let flags = row[2] as u8;
        complete += u32::from(flags & COMPLETE != 0);
        forecast += u32::from(flags & (COMPLETE | FORECAST) == (COMPLETE | FORECAST));
        stale += u32::from(flags & STALE != 0);
        future += u32::from(flags & FUTURE != 0);
        // Missing or stale evidence invalidates coverage. Don't substitute
        // zero rainfall into any of the three reservoir scenarios.
        if flags & (COMPLETE | STALE | FUTURE) == COMPLETE {
            for j in 0..3 {
                water[j] = (water[j] * retention[j] + row[0] - et[j] * row[1]).clamp(0., capacity);
            }
            if flags & FREEZE != 0 {
                freeze = Some(i)
            }
            snow |= flags & SNOW != 0;
        }
        if i + 1 < history {
            continue;
        }
        let thawing = freeze.is_some_and(|at| at < i && (i - at) as f64 <= lookback);
        result.extend_from_slice(&water);
        result.extend_from_slice(&[
            (i + 1) as f64,
            f64::from(complete),
            f64::from(forecast),
            f64::from(stale),
            f64::from(future),
            f64::from(freeze == Some(i)),
            f64::from(thawing),
            f64::from(snow),
        ]);
    }
    Ok(result)
}

/// One pass over route sections. Indices 0..3 correspond to firm through
/// difficult. Negative conditions indicate an unassessed section.
#[wasm_bindgen(js_name=groundDistances)]
pub fn distances(sections: &[f64]) -> Result<Vec<f64>, &'static str> {
    if !sections.len().is_multiple_of(6) {
        return Err("Invalid ground sections");
    }
    let mut totals = [0.; 5];
    let mut estimated = [0.; 4];
    let mut muddy = [0.; 3];
    let mut longest = [0.; 3];
    let (mut start, mut end) = (0., -1.);
    for row in sections.chunks_exact(6) {
        let [from, to, flags, lo, mid, hi] = [row[0], row[1], row[2], row[3], row[4], row[5]];
        let flags = flags as u8;
        let metres = to - from;
        totals[0] += metres;
        if flags & 1 != 0 {
            totals[2] += metres;
        }
        if flags & 2 != 0 {
            totals[3] += metres;
        }
        if flags & 4 != 0 {
            totals[4] += metres;
        }
        if (0.0..4.0).contains(&mid) {
            totals[1] += metres;
            estimated[mid as usize] += metres;
            for (i, level) in [lo, mid, hi].iter().enumerate() {
                if *level >= 2. {
                    muddy[i] += metres;
                }
            }
        }
        if mid >= 2. {
            if end != from {
                start = from;
            }
            end = to;
            if end - start > longest[2] {
                longest = [start, end, end - start]
            }
        } else {
            end = -1.;
        }
    }
    Ok([&totals[..], &estimated, &muddy, &longest].concat())
}

/// The Worker requests several overlapping histories for each cell. Rows
/// run backwards from the cutoff. NaN marks a missing field independently.
#[wasm_bindgen(js_name=groundHistory)]
pub fn history(hours: &[f64], windows: &[u32]) -> Result<Vec<f64>, &'static str> {
    let mut output = Vec::with_capacity(windows.len() * 9);
    let mut totals = [0.; 9];
    let mut cursor = 0;
    for &window in windows {
        let count = window as usize;
        if count < cursor || count > hours.len() / 4 {
            return Err("Invalid ground history window");
        }
        for row in hours[cursor * 4..count * 4].chunks_exact(4) {
            for field in 0..3 {
                if row[field].is_finite() {
                    totals[field * 3] += row[field];
                    totals[field * 3 + 1] += 1.;
                    totals[field * 3 + 2] += row[3];
                }
            }
        }
        output.extend_from_slice(&totals);
        cursor = count;
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn independently_missing_fields_remain_missing() {
        let input = [f64::NAN, 1., 2., 1., 4., 5., 6., 0.];
        let totals = history(&input, &[1, 2]).unwrap();
        assert_eq!(&totals[..3], &[0., 0., 0.]);
        assert_eq!(&totals[9..], &[4., 1., 0., 6., 2., 1., 8., 2., 1.]);
    }

    #[test]
    fn invalid_hours_never_update_storage() {
        let model = [1., 60., 2., 0., 1., 0., 1., 1., 0., 2., 1., 0.];
        let hours = [
            3.,
            0.,
            (COMPLETE | FREEZE) as f64,
            8.,
            0.,
            (COMPLETE | FUTURE) as f64,
            9.,
            0.,
            (COMPLETE | STALE) as f64,
            5.,
            0.,
            0.,
        ];
        let result = timeline(&hours, &model).unwrap();
        assert_eq!(&result[33..], &[3., 4., 5., 4., 3., 0., 1., 1., 0., 0., 0.]);
        assert_eq!(result[20], 1.);
    }
    #[test]
    fn transport_breaks_stretches() {
        let rows = [
            0., 20., 0., 1., 2., 3., 40., 60., 0., 2., 2., 3., 60., 80., 0., 1., 3., 3.,
        ];
        let coverage = distances(&rows).unwrap();
        assert_eq!(&coverage[9..], &[20., 60., 60., 40., 80., 40.]);
    }
}
