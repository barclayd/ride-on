//! Build a sparse temperature chart for selected rides only. Retain extrema,
//! every change in the missing-data mask and the regular ten-minute grid.
//! Local calendar and timezone conversion of these instants belongs to JS.

use super::weather::Series;
use wasm_bindgen::prelude::*;

const STEP: f64 = 600_000.;

struct Display {
    air: Series,
    feels: Series,
    basis: u8,
}

#[derive(Clone, Copy)]
struct Point {
    at: f64,
    air: f64,
    feels: f64,
}

impl Point {
    fn read(site: Option<&Display>, at: f64) -> Self {
        Self {
            at,
            air: site.map_or(f64::NAN, |s| s.air.at(at)),
            feels: site.map_or(f64::NAN, |s| s.feels.at(at)),
        }
    }

    fn mask(&self, has_feels: bool) -> (bool, bool) {
        (self.air.is_nan(), has_feels && self.feels.is_nan())
    }
}

#[wasm_bindgen]
pub struct TemperatureChart {
    sites: Vec<Display>,
    legs: Box<[[f64; 3]]>,
    distance: f64,
    has_feels: bool,
}

#[wasm_bindgen]
impl TemperatureChart {
    #[wasm_bindgen(constructor)]
    pub fn new(geometry: &[f64], distance: f64) -> Result<TemperatureChart, &'static str> {
        let (legs, rem) = geometry.as_chunks::<3>();
        if !rem.is_empty() {
            return Err("Invalid chart geometry");
        }
        Ok(Self {
            sites: Vec::new(),
            legs: legs.into(),
            distance,
            has_feels: false,
        })
    }

    #[wasm_bindgen(js_name = addSite)]
    pub fn add_site(
        &mut self,
        mut air: &[f64],
        mut feels: &[f64],
        derived: bool,
        has_feels: bool,
    ) -> Result<(), &'static str> {
        self.sites.push(Display {
            air: Series::parse(&mut air).ok_or("Invalid air temperature series")?,
            feels: Series::parse(&mut feels).ok_or("Invalid feels-like series")?,
            basis: if derived { 2 } else { 1 },
        });
        self.has_feels |= has_feels;
        Ok(())
    }

    pub fn trace(&self, departure: f64, finish: f64) -> Vec<f64> {
        let duration = finish - departure;
        let time = |m| departure + duration * m / self.distance;
        let site = |id: f64| self.sites.get(id as usize);
        let mut points = Vec::with_capacity(64);
        let mut i = 0;
        let mut t = departure;
        while t < finish {
            while i + 1 < self.legs.len() && time(self.legs[i][1]) <= t {
                i += 1;
            }
            let source = self
                .legs
                .get(i)
                .filter(|&&[a, b, _]| time(a) <= t && t < time(b))
                .and_then(|leg| site(leg[2]));
            points.push(Point::read(source, t));
            t += STEP;
        }
        points.push(Point::read(
            self.legs.last().and_then(|leg| site(leg[2])),
            finish,
        ));

        let mut previous: Option<Point> = None;
        let mut extrema: [Option<Point>; 4] = [None; 4];
        let mut basis = 0;
        let mut integral = 0.;
        let mut times = Vec::with_capacity(4);
        for &[from, to, id] in &self.legs {
            let start = time(from);
            let end = time(to);
            let source = site(id);
            times.clear();
            if let Some(site) = source {
                site.air.knots(start, end, &mut times);
                site.feels.knots(start, end, &mut times);
            }
            times.sort_unstable_by(f64::total_cmp);
            times.push(end);
            let mut last: Option<Point> = None;
            let (mut area, mut span) = (0., 0.);
            let mut take = |mut point: Point| {
                if let Some(left) = last {
                    let dt = point.at - left.at;
                    // NaN propagates a gap through the whole integral.
                    area += ((left.air + point.air) / 2.) * dt;
                    span += dt;
                }
                last = Some(point);
                if point.at == end && end < finish {
                    // Keep the outgoing left limit distinct at a jump.
                    point.at -= 1_f64.min((end - start) / 2.);
                }
                if !point.feels.is_nan() {
                    if let Some(s) = source {
                        basis |= s.basis;
                    }
                }
                if point.air < extrema[0].map_or(f64::INFINITY, |p| p.air) {
                    extrema[0] = Some(point);
                }
                if point.air > extrema[1].map_or(f64::NEG_INFINITY, |p| p.air) {
                    extrema[1] = Some(point);
                }
                if point.feels < extrema[2].map_or(f64::INFINITY, |p| p.feels) {
                    extrema[2] = Some(point);
                }
                if point.feels > extrema[3].map_or(f64::NEG_INFINITY, |p| p.feels) {
                    extrema[3] = Some(point);
                }
                let mask = point.mask(self.has_feels);
                if mask != previous.map_or((false, false), |p| p.mask(self.has_feels)) {
                    if let Some(before) = previous.filter(|_| mask != (false, false)) {
                        points.push(before);
                    }
                    points.push(point);
                }
                previous = Some(point);
            };
            take(Point::read(source, start));
            let mut left = start;
            for &right in &times {
                if left == right {
                    continue;
                }
                let middle = Point::read(source, (left + right) / 2.);
                if middle.air.is_nan() || middle.feels.is_nan() {
                    take(middle);
                }
                take(Point::read(source, right));
                left = right;
            }
            integral += if span > 0. {
                (area / span) * (end - start)
            } else {
                f64::NAN
            };
        }
        points.extend(extrema.into_iter().flatten());
        // Last value for each timestamp wins, as when inserting into a Map.
        points.sort_by(|a, b| a.at.total_cmp(&b.at));
        let mut out = Vec::with_capacity(2 + points.len() * 3);
        out.extend_from_slice(&[integral / duration, basis as f64]);
        let mut last = f64::NAN;
        for point in points {
            if point.at == last {
                out.truncate(out.len() - 3);
            }
            out.extend_from_slice(&[point.at, point.air, point.feels]);
            last = point.at;
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_short_missing_leg_breaks_the_trace_and_the_mean() {
        let mut c = TemperatureChart::new(&[0., 1., 0., 1., 2., 1., 2., 20., 0.], 20.).unwrap();
        c.add_site(&[2., 0., 0., 5., 9.], &[0., 0., 0.], false, false)
            .unwrap();
        let data = c.trace(0., 3_600_000.);
        assert!(data[0].is_nan());
        assert!(data[2..]
            .chunks_exact(3)
            .any(|p| p[0] == 180_000. && p[1].is_nan()));
        assert!(data[2..]
            .chunks_exact(3)
            .any(|p| p[0] == 360_000. && !p[1].is_nan()));
    }
}
