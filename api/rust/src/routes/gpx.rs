//! Turn SAX point records into a validated route and distance-based samples.
//! The compact arrays returned here are expanded once by routes/gpx.ts.
use super::geometry::{encode, Point};
use super::*;
use js_sys::{Float64Array, Math};

/// A 10 m descent buffer ignores short oscillations while keeping sustained
/// climbs. Interpolating extra samples does not change the ascent estimate.
/// https://brouter.de/brouter/elevation.html
#[wasm_bindgen(js_name=filteredAscent)]
pub fn filtered_ascent(elevations: &[f64]) -> f64 {
    let mut ascent = 0.;
    let mut buffer = 0.;
    for pair in elevations.windows(2) {
        buffer += pair[1] - pair[0];
        if buffer > 0. {
            ascent += buffer;
            buffer = 0.;
        } else {
            buffer = buffer.max(-10.);
        }
    }
    ascent
}

fn bearing(a: Point, b: Point) -> f64 {
    let rad = std::f64::consts::PI / 180.;
    let delta = (b.lon - a.lon) * rad;
    let cos_b = Math::cos(b.lat * rad);
    let angle = Math::atan2(
        Math::sin(delta) * cos_b,
        Math::cos(a.lat * rad) * Math::sin(b.lat * rad)
            - Math::sin(a.lat * rad) * cos_b * Math::cos(delta),
    );
    (angle / rad + 360.) % 360.
}

struct Track {
    points: Vec<Point>,
    heights: Vec<f64>,
    cumulative: Vec<f64>,
}

impl Track {
    fn parse(records: &[f64]) -> Result<Self> {
        let size = records.len() / 4;
        let mut path = Self {
            points: Vec::with_capacity(size),
            heights: Vec::with_capacity(size),
            cumulative: Vec::with_capacity(size),
        };
        let mut distance = 0.;
        let mut gap = false;
        for point in records.chunks(4) {
            let &[lat, lon, height, starts_segment] = point else {
                return Err("Invalid GPX record.".into());
            };
            let point = Point { lat, lon };
            if let Some(previous) = path.points.last() {
                let step = previous.metres(point);
                if starts_segment != 0. && step > 1. {
                    return Err(
                        "Disconnected GPX segments need to be uploaded as separate routes.".into(),
                    );
                }
                if step < 0.01 {
                    continue;
                }
                gap |= step > 5000.;
                distance += step;
            }
            path.points.push(point);
            path.heights.push(height);
            path.cumulative.push(distance);
        }
        if path.points.len() < 2 {
            return Err("A route needs at least two distinct points.".into());
        }
        if gap {
            return Err("A gap between consecutive route points exceeds 5 km.".into());
        }
        if !(100.0..=400_000.0).contains(&distance) {
            return Err("Routes must be between 100 metres and 400 kilometres.".into());
        }
        Ok(path)
    }
    fn at(&self, target: f64, index: &mut usize) -> (Point, Point, Point) {
        // Both tables are sampled in increasing distance order. Each pass
        // advances monotonically, including across the international date line.
        while *index + 1 < self.points.len() && self.cumulative[*index] < target {
            *index += 1
        }
        let i = *index;
        let a = self.points[i - 1];
        let b = self.points[i];
        let from = self.cumulative[i - 1];
        let fraction = ((target - from) / (self.cumulative[i] - from)).clamp(0., 1.);
        let delta = (b.lon - a.lon + 540.) % 360. - 180.;
        let point = Point {
            lat: a.lat + fraction * (b.lat - a.lat),
            lon: (a.lon + fraction * delta + 540.) % 360. - 180.,
        };
        (point, a, b)
    }
}

#[wasm_bindgen(js_name=sampleGpx)]
pub fn sample(records: &[f64]) -> Result {
    let track = Track::parse(records)?;
    let distance = track.cumulative[track.cumulative.len() - 1];
    let ascent = if track.heights.iter().all(|h| h.is_finite()) {
        filtered_ascent(&track.heights).into()
    } else {
        Value::NULL
    };
    let sites = (distance / 10_000.).ceil() as usize + 1;
    let mut weather = Vec::with_capacity(sites * 3);
    let mut index = 1;
    for site in 0..sites {
        let metres = (site as f64 * 10_000.).min(distance);
        let (point, _, _) = track.at(metres, &mut index);
        weather.extend([metres, point.lat, point.lon]);
    }
    let mut legs = Vec::with_capacity((distance / 500.).ceil() as usize * 6);
    let mut from = 0.;
    let mut nearest = 0;
    index = 1;
    while from < distance {
        let to = (from + 500.).min(distance);
        let mid = (from + to) / 2.;
        while nearest + 1 < sites
            && (weather[3 * (nearest + 1)] - mid).abs() < (weather[3 * nearest] - mid).abs()
        {
            nearest += 1;
        }
        let (point, a, b) = track.at(mid, &mut index);
        legs.extend([
            from,
            to,
            point.lat,
            point.lon,
            bearing(a, b),
            nearest as f64,
        ]);
        from = to;
    }
    Ok(obj! {
        "geometry"=>encode(&track.points),"distanceM"=>distance,"ascentM"=>ascent,
        "duplicates"=>track.points.len()!=records.len()/4,
        "weather"=>Float64Array::from(weather.as_slice()),"legs"=>Float64Array::from(legs.as_slice())
    })
}
