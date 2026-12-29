//! Geometry shared by GPX imports, ride overlap and Strava matching.
//! Use the host's trigonometric functions and operation order so stored
//! coordinates and threshold decisions agree with existing route snapshots.
use super::*;
use js_sys::Math;
use std::f64::consts::PI;

#[derive(Clone, Copy)]
pub(crate) struct Point {
    pub lat: f64,
    pub lon: f64,
}

impl Point {
    pub fn metres(self, other: Point) -> f64 {
        let d_lat = (other.lat - self.lat) * PI / 180.;
        let d_lon = (other.lon - self.lon) * PI / 180.;
        let lat1 = self.lat * PI / 180.;
        let lat2 = other.lat * PI / 180.;
        let a = Math::sin(d_lat / 2.);
        let b = Math::sin(d_lon / 2.);
        let h = a * a + Math::cos(lat1) * Math::cos(lat2) * (b * b);
        12_742. * Math::asin(h.clamp(0., 1.).sqrt()) * 1000.
    }
    pub fn vector(self) -> [f64; 3] {
        let lat = self.lat * PI / 180.;
        let lon = self.lon * PI / 180.;
        let radius = 6_371_000. * Math::cos(lat);
        [
            radius * Math::cos(lon),
            radius * Math::sin(lon),
            6_371_000. * Math::sin(lat),
        ]
    }
}

pub(crate) fn subtract(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
pub(crate) fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn append(data: &mut String, delta: i32) {
    let mut value = ((delta << 1) ^ (delta >> 31)) as u32;
    while value >= 32 {
        data.push(char::from((value as u8 & 31) + 95));
        value >>= 5;
    }
    data.push(char::from(value as u8 + 63));
}

// Bounded, iterative Douglas-Peucker on Earth-centred metres. A bitmap
// preserves point order without a hash set or a final sort.
pub(super) fn encode(points: &[Point]) -> Value {
    if points.len() < 2 {
        return Value::NULL;
    }
    let vectors: Vec<_> = points.iter().map(|p| p.vector()).collect();
    let mut keep = vec![false; points.len()];
    let end = points.len() - 1;
    keep[0] = true;
    keep[end] = true;
    let mut pending = vec![(0, end)];
    let mut work = 0;
    let mut count = 2;
    while let Some((first, last)) = pending.pop() {
        work += last - first - 1;
        if work > 2_000_000 {
            return Value::NULL;
        }
        let a = vectors[first];
        let d = subtract(vectors[last], a);
        let length = dot(d, d);
        let mut maximum = 4.; // two metres squared
        let mut farthest = first;
        for (offset, &point) in vectors[first + 1..last].iter().enumerate() {
            let p = subtract(point, a);
            let t = if length == 0. {
                0.
            } else {
                (dot(p, d) / length).clamp(0., 1.)
            };
            let residual = subtract(p, [t * d[0], t * d[1], t * d[2]]);
            let error = dot(residual, residual);
            if error > maximum {
                maximum = error;
                farthest = first + 1 + offset;
            }
        }
        if farthest != first {
            keep[farthest] = true;
            count += 1;
            pending.push((first, farthest));
            pending.push((farthest, last));
        }
    }
    let mut data = String::with_capacity(count * 6);
    let mut lat = 0;
    let mut lon = 0;
    for (&point, retained) in points.iter().zip(keep) {
        if !retained {
            continue;
        }
        let next_lat = Math::round(point.lat * 1e6) as i32;
        let next_lon = Math::round(point.lon * 1e6) as i32;
        append(&mut data, next_lat - lat);
        append(&mut data, next_lon - lon);
        lat = next_lat;
        lon = next_lon;
    }
    if data.len() > 1_200_000 {
        return Value::NULL;
    }
    obj! {"version"=>1,"encoding"=>"polyline6","data"=>data,"pointCount"=>count as u32}
}

#[wasm_bindgen(js_name=encodePolyline)]
pub fn encode_polyline(raw: &[f64]) -> Value {
    if raw.len() > 200_000 {
        return Value::NULL;
    }
    let mut points: Vec<Point> = Vec::with_capacity(raw.len() / 2);
    for pair in raw.chunks_exact(2) {
        let p = Point {
            lat: pair[0],
            lon: pair[1],
        };
        if !(-90.0..=90.0).contains(&p.lat)
            || !(-180.0..=180.0).contains(&p.lon)
            || points.last().is_some_and(|last| last.metres(p) > 5000.)
        {
            return Value::NULL;
        }
        points.push(p);
    }
    encode(&points)
}

fn decode_delta(bytes: &mut std::str::Bytes<'_>) -> Result<i64> {
    let mut value = 0_i64;
    for shift in (0..=30).step_by(5) {
        let Some(byte) = bytes.next() else { break };
        if !(63..=126).contains(&byte) {
            return Err(js_sys::Error::new("Invalid encoded geometry").into());
        }
        let chunk = byte - 63;
        value |= i64::from(chunk & 31) << shift;
        if chunk < 32 {
            return Ok((value >> 1) ^ -(value & 1));
        }
    }
    Err(js_sys::Error::new("Truncated encoded geometry").into())
}

#[wasm_bindgen(js_name=decodePolyline)]
pub fn decode_polyline(data: &str, count: u32) -> Result<Vec<f64>> {
    let mut points = Vec::with_capacity(count.min(100_000) as usize * 2);
    let mut bytes = data.bytes();
    let mut lat = 0_i64;
    let mut lon = 0_i64;
    while bytes.len() > 0 {
        lat += decode_delta(&mut bytes)?;
        lon += decode_delta(&mut bytes)?;
        if lat.abs() > 90_000_000 || lon.abs() > 180_000_000 || points.len() >= 200_000 {
            return Err(js_sys::Error::new("Invalid encoded coordinate").into());
        }
        points.push(lat as f64 / 1e6);
        points.push(lon as f64 / 1e6);
    }
    if points.len() / 2 != count as usize {
        return Err(js_sys::Error::new("Geometry count mismatch").into());
    }
    Ok(points)
}

pub(crate) type Vector = [f64; 3];
pub(crate) fn lerp(a: Vector, b: Vector, t: f64) -> Vector {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

pub(crate) fn decode(geometry: &Value) -> Result<Vec<f64>> {
    decode_polyline(
        &string(&get(geometry, "data"))?,
        number(&get(geometry, "pointCount"))? as u32,
    )
}

pub(crate) fn coordinates(raw: &[f64]) -> impl Iterator<Item = Point> + '_ {
    raw.chunks_exact(2).map(|xy| Point {
        lat: xy[0],
        lon: xy[1],
    })
}

// A dense list of recorded pieces with integer-keyed buckets. Lookups visit
// exactly the 27 adjacent cells used by both existing coverage algorithms.
pub(crate) struct Grid<const METRES: i32> {
    cells: std::collections::HashMap<[i32; 3], Vec<usize>>,
}
impl<const METRES: i32> Grid<METRES> {
    pub fn new() -> Self {
        Self {
            cells: std::collections::HashMap::new(),
        }
    }
    fn cell(position: Vector) -> [i32; 3] {
        position.map(|v| (v / f64::from(METRES)).floor() as i32)
    }
    pub fn insert(&mut self, position: Vector, index: usize) {
        self.cells
            .entry(Self::cell(position))
            .or_default()
            .push(index);
    }
    pub fn visit<E>(
        &self,
        position: Vector,
        mut visit: impl FnMut(usize) -> std::result::Result<(), E>,
    ) -> std::result::Result<(), E> {
        let [x, y, z] = Self::cell(position);
        for dx in -1..=1 {
            for dy in -1..=1 {
                for dz in -1..=1 {
                    if let Some(indices) = self.cells.get(&[x + dx, y + dy, z + dz]) {
                        for &index in indices {
                            visit(index)?;
                        }
                    }
                }
            }
        }
        Ok(())
    }
}
