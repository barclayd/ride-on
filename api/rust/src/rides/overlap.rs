//! Union of historical road coverage. Match in Earth-centred metres so that
//! touching the date line does not break a segment. Temporal applies local-day
//! recency to these reusable groups in the Worker.
use super::*;
use crate::routes::geometry::{coordinates, decode, dot, lerp, subtract, Grid, Vector};
use std::collections::HashMap;
use wasm_bindgen::prelude::*;

struct Piece {
    start: Vector,
    heading: Vector,
    mid: Vector,
    length: f64,
}

fn limit() -> Value {
    js_sys::Error::new("history_assessment_limit").into()
}

fn pieces(
    data: &Value,
    count: &mut usize,
    mut visit: impl FnMut(Piece) -> Result<()>,
) -> Result<()> {
    let raw = decode(data)?;
    let mut points = coordinates(&raw);
    let Some(mut previous) = points.next() else {
        return Ok(());
    };
    let mut a = previous.vector();
    for point in points {
        let length = previous.metres(point);
        let b = point.vector();
        if length >= 0.05 {
            let n = (length / 20.).ceil() as usize;
            *count += n;
            if *count > 150_000 {
                return Err(limit());
            }
            let mut start = a;
            for i in 0..n {
                let end = lerp(a, b, (i + 1) as f64 / n as f64);
                visit(Piece {
                    start,
                    heading: subtract(end, start),
                    mid: lerp(a, b, (i as f64 + 0.5) / n as f64),
                    length: length / n as f64,
                })?;
                start = end;
            }
        }
        a = b;
        previous = point;
    }
    Ok(())
}

fn matches(candidate: &Piece, historical: &Piece, cosine: f64) -> bool {
    let d = candidate.heading;
    let other = historical.heading;
    let squared = dot(other, other);
    if dot(d, other).abs() < cosine * (dot(d, d) * squared).sqrt() {
        return false;
    }
    let t = (dot(subtract(candidate.mid, historical.start), other) / squared).clamp(0., 1.);
    let offset = subtract(
        [
            historical.start[0] + other[0] * t,
            historical.start[1] + other[1] * t,
            historical.start[2] + other[2] * t,
        ],
        candidate.mid,
    );
    dot(offset, offset) <= 64.
}

#[wasm_bindgen(js_name=historyCoverage)]
pub fn coverage(history: Array, routes: Array) -> Result {
    // The D1 reader already limits comparisons to 128 distinct geometries.
    // A bit per path replaces a per-piece Set, sorted strings and key joins.
    if history.length() > 128 {
        return Err(limit());
    }
    let mut grid = Grid::<50>::new();
    let mut indexed = Vec::new();
    let mut count = 0;
    let mut hashes = Vec::new();
    for (id, entry) in history.iter().enumerate() {
        hashes.push(get(&entry, "hash"));
        let bit = 1_u128 << id;
        pieces(&get(&entry, "geometry"), &mut count, |piece| {
            grid.insert(piece.mid, indexed.len());
            indexed.push((piece, bit));
            Ok(())
        })?;
    }
    let output = Array::new();
    let mut comparisons = 0;
    let cosine = js_sys::Math::cos(std::f64::consts::PI / 12.);
    for route in routes.iter() {
        let mut groups: Vec<(u128, f64)> = Vec::new();
        let mut positions = HashMap::new();
        let mut length = 0.;
        pieces(&get(&route, "geometry"), &mut count, |candidate| {
            length += candidate.length;
            let mut mask = 0;
            grid.visit(candidate.mid, |index| {
                comparisons += 1;
                if comparisons > 5_000_000 {
                    return Err(limit());
                }
                let (other, bit) = &indexed[index];
                if mask & bit == 0 && matches(&candidate, other, cosine) {
                    mask |= bit;
                }
                Ok(())
            })?;
            // Preserve the original first-seen order when summing lengths.
            let pos = positions.entry(mask).or_insert_with(|| {
                groups.push((mask, 0.));
                groups.len() - 1
            });
            groups[*pos].1 += candidate.length;
            Ok(())
        })?;
        if length == 0. {
            return Err(js_sys::Error::new("history_geometry_unavailable").into());
        }
        let values = Array::new();
        for (mut mask, metres) in groups {
            let group = Array::new();
            while mask != 0 {
                group.push(&hashes[mask.trailing_zeros() as usize]);
                mask &= mask - 1;
            }
            values.push(&obj! {"hashes"=>group,"length"=>metres});
        }
        output.push(&obj! {"length"=>length,"groups"=>values});
    }
    Ok(output.into())
}
