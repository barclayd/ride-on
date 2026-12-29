//! Numeric forecast layout shared with prepared-weather.ts. An hourly column
//! stores its origin and values only. Irregular columns retain each sample's
//! validity and optional [start, end) period, including null values (NaN).
//! A missing value is a gap, never permission to substitute another sample.

const HOUR: f64 = 3_600_000.;
const INSTANT: f64 = 0.;
const PERIOD: f64 = 1.;

pub(super) struct Series {
    origin: f64,
    mode: f64,
    data: Box<[f64]>,
}

#[derive(Clone, Copy)]
pub(super) struct Reading {
    pub air: f64,
    pub min: [f64; 2],
    pub max: [f64; 2],
    pub speed: f64,
    pub direction: f64,
    pub gust: f64,
    pub rate: f64,
    pub probability: f64,
    pub cloud: f64,
    pub sky: f64,
}

impl Series {
    pub(super) fn parse(input: &mut &[f64]) -> Option<Self> {
        let (&[length, origin, mode], rest) = input.split_first_chunk::<3>()?;
        let stride = if mode == INSTANT || mode == PERIOD {
            1
        } else {
            4
        };
        let (values, rest) = rest.split_at_checked((length as usize).checked_mul(stride)?)?;
        *input = rest;
        Some(Self {
            origin,
            mode,
            data: values.into(),
        })
    }

    #[inline]
    pub(super) fn at(&self, at: f64) -> f64 {
        if self.mode != INSTANT {
            return self
                .temperature(at, at, at)
                .map_or(f64::NAN, |(air, _, _)| air);
        }
        let elapsed = at - self.origin;
        if elapsed < 0. {
            return f64::NAN;
        }
        let i = (elapsed / HOUR) as usize;
        let Some(&a) = self.data.get(i) else {
            return f64::NAN;
        };
        let dt = elapsed - i as f64 * HOUR;
        if dt == 0. {
            return a;
        }
        self.data
            .get(i + 1)
            .map_or(f64::NAN, |b| a + (b - a) * dt / HOUR)
    }

    pub(super) fn knots(&self, start: f64, end: f64, out: &mut Vec<f64>) {
        if self.mode == INSTANT {
            let first = ((start - self.origin) / HOUR).ceil() as usize;
            for i in first..self.data.len() {
                let t = self.origin + i as f64 * HOUR;
                if t >= end {
                    break;
                }
                if t > start {
                    out.push(t);
                }
            }
        } else {
            let (knots, _) = self.data.as_chunks::<4>();
            let i = knots.partition_point(|k| k[0] <= start);
            for k in &knots[i..] {
                if k[0] >= end {
                    break;
                }
                out.push(k[0]);
            }
        }
    }

    #[inline]
    fn hourly(&self, origin: f64, len: usize, mode: f64) -> bool {
        self.origin == origin && self.mode == mode && self.data.len() == len
    }

    #[inline]
    fn sample(&self, at: f64) -> f64 {
        if self.mode == INSTANT || self.mode == PERIOD {
            let elapsed = at - self.origin;
            if elapsed < 0. {
                return if self.mode == INSTANT && elapsed >= -HOUR / 2. {
                    self.data.first().copied().unwrap_or(f64::NAN)
                } else {
                    f64::NAN
                };
            }
            let index = (elapsed / HOUR) as usize;
            let later = self.mode == INSTANT && elapsed - index as f64 * HOUR > HOUR / 2.;
            return self
                .data
                .get(index + usize::from(later))
                .copied()
                .unwrap_or(f64::NAN);
        }

        let (rows, _) = self.data.as_chunks::<4>();
        let low = rows.partition_point(|s| s[0] < at);
        let mut nearest = f64::NAN;
        let mut distance = f64::INFINITY;
        for &[time, value, start, end] in &rows[low.saturating_sub(1)..rows.len().min(low + 2)] {
            if !start.is_nan() {
                if start <= at && at < end {
                    return value;
                }
            } else {
                let delta = (time - at).abs();
                // Equal distance keeps the earlier instant. A containing
                // period takes precedence over even an exact instant.
                if delta < distance {
                    distance = delta;
                    nearest = value;
                }
            }
        }
        if distance <= HOUR / 2. {
            nearest
        } else {
            f64::NAN
        }
    }

    #[inline]
    fn temperature(&self, start: f64, at: f64, end: f64) -> Option<(f64, [f64; 2], [f64; 2])> {
        if end < start {
            return None;
        }
        if self.mode == INSTANT {
            let start = start - self.origin;
            let end = end - self.origin;
            let at = at - self.origin;
            let limit = self.data.len().checked_sub(1)? as f64 * HOUR;
            if start < 0. || end > limit || at < 0. || at > limit {
                return None;
            }
            let first = (start / HOUR) as usize;
            let last = (end / HOUR) as usize;
            let interpolate = |elapsed: f64, i: usize| {
                let value = self.data[i];
                let offset = elapsed - i as f64 * HOUR;
                if offset == 0. {
                    value
                } else {
                    value + (self.data[i + 1] - value) * offset / HOUR
                }
            };
            let initial = interpolate(start, first);
            let air = interpolate(at, (at / HOUR) as usize);
            let final_value = interpolate(end, last);
            if initial.is_nan() || air.is_nan() || final_value.is_nan() {
                return None;
            }
            let mut min = [initial, start + self.origin];
            let mut max = min;
            for i in first + 1..=last {
                let value = self.data[i];
                if value.is_nan() {
                    return None;
                }
                if value < min[0] {
                    min = [value, self.origin + i as f64 * HOUR];
                }
                if value > max[0] {
                    max = [value, self.origin + i as f64 * HOUR];
                }
            }
            if final_value < min[0] {
                min = [final_value, end + self.origin];
            }
            if final_value > max[0] {
                max = [final_value, end + self.origin];
            }
            return Some((air, min, max));
        }

        let (knots, _) = self.data.as_chunks::<4>();
        let index = |time: f64| knots.partition_point(|k| k[0] < time);
        let value_at = |time: f64, i: usize| {
            let &[right, b, ..] = knots.get(i)?;
            if right == time {
                return (!b.is_nan()).then_some(b);
            }
            let &[left, a, ..] = knots.get(i.checked_sub(1)?)?;
            if right <= left || right - left > HOUR || a.is_nan() || b.is_nan() {
                return None;
            }
            Some(a + (b - a) * (time - left) / (right - left))
        };
        let air = value_at(at, index(at))?;
        let first = index(start);
        let mut min = [value_at(start, first)?, start];
        let mut max = min;
        let mut previous = start;
        // Valid endpoints can straddle a missing or coarser-than-hourly
        // reading. Walk all interior knots, keeping the earliest tied extrema.
        for i in first..=knots.len() {
            let time = knots.get(i).map_or(end, |k| k[0].min(end));
            if time == previous && time < end {
                continue;
            }
            if time - previous > HOUR {
                return None;
            }
            let value = value_at(time, i)?;
            if value < min[0] {
                min = [value, time];
            }
            if value > max[0] {
                max = [value, time];
            }
            if time == end {
                break;
            }
            previous = time;
        }
        Some((air, min, max))
    }
}

// Public single-reading helpers exercise the same sampler as the two batched
// production paths. Missing or non-instant temperatures never bridge a gap.
#[wasm_bindgen::prelude::wasm_bindgen(js_name = temperatureAt)]
pub fn temperature_at(mut column: &[f64], time: f64) -> f64 {
    Series::parse(&mut column).map_or(f64::NAN, |series| series.at(time))
}

#[wasm_bindgen::prelude::wasm_bindgen(js_name = temperatureRange)]
pub fn temperature_range(mut column: &[f64], start: f64, end: f64) -> Vec<f64> {
    let range = Series::parse(&mut column).and_then(|series| series.temperature(start, start, end));
    if let Some((_, min, max)) = range {
        vec![min[0], min[1], max[0], max[1]]
    } else {
        Vec::new()
    }
}

pub(super) struct Site {
    columns: [Series; 8],
    aligned: bool,
}

impl Site {
    pub fn parse(mut input: &[f64]) -> Option<Self> {
        let mut next = || Series::parse(&mut input);
        let columns = [
            next()?,
            next()?,
            next()?,
            next()?,
            next()?,
            next()?,
            next()?,
            next()?,
        ];
        if !input.is_empty() {
            return None;
        }
        let [air, speed, direction, gust, rate, probability, cloud, sky] = &columns;
        let origin = air.origin;
        let len = air.data.len();
        let aligned = air.mode == INSTANT
            && speed.hourly(origin, len, INSTANT)
            && direction.hourly(origin, len, INSTANT)
            && gust.hourly(origin, len, PERIOD)
            && rate.hourly(origin, len, PERIOD)
            && probability.hourly(origin, len, PERIOD)
            && (cloud.data.is_empty() || cloud.hourly(origin, len, PERIOD))
            && (sky.data.is_empty() || sky.hourly(origin, len, INSTANT));
        Some(Self { columns, aligned })
    }

    #[inline]
    pub fn sample(&self, start: f64, at: f64, end: f64, require_cloud: bool) -> Option<Reading> {
        let [temps, speed, direction, gust, rate, probability, cloud, sky] = &self.columns;
        let (air, min, max) = temps.temperature(start, at, end)?;
        let [speed, direction, gust, rate, probability, cloud, sky] = if self.aligned {
            // The temperature check above bounds the nearest instant and
            // containing period for all seven aligned columns.
            let elapsed = at - temps.origin;
            let i = (elapsed / HOUR) as usize;
            let near = i + usize::from(elapsed - i as f64 * HOUR > HOUR / 2.);
            [
                speed.data[near],
                direction.data[near],
                gust.data[i],
                rate.data[i],
                probability.data[i],
                cloud.data.get(i).copied().unwrap_or(f64::NAN),
                sky.data.get(near).copied().unwrap_or(f64::NAN),
            ]
        } else {
            [
                speed.sample(at),
                direction.sample(at),
                gust.sample(at),
                rate.sample(at),
                probability.sample(at),
                cloud.sample(at),
                sky.sample(at),
            ]
        };
        if speed.is_nan()
            || direction.is_nan()
            || gust.is_nan()
            || rate.is_nan()
            || probability.is_nan()
            || (require_cloud && cloud.is_nan())
        {
            return None;
        }
        Some(Reading {
            air,
            min,
            max,
            speed,
            direction,
            gust,
            rate,
            probability,
            cloud,
            sky,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const N: f64 = f64::NAN;

    fn column(mode: f64, data: &[f64]) -> Series {
        Series {
            mode,
            data: data.into(),
            origin: 0.,
        }
    }

    #[test]
    fn instant_ties_and_period_boundaries_differ() {
        let wind = column(INSTANT, &[1., 2.]);
        let gust = column(PERIOD, &[3., 4.]);
        assert_eq!(wind.sample(HOUR / 2.), 1.);
        assert_eq!(wind.sample(HOUR / 2. + 1.), 2.);
        assert_eq!(gust.sample(HOUR - 1.), 3.);
        assert_eq!(gust.sample(HOUR), 4.);
        assert!(gust.sample(2. * HOUR).is_nan());
        assert_eq!(wind.sample(-HOUR / 2.), 1.);
        assert!(wind.sample(-HOUR / 2. - 1.).is_nan());
    }

    #[test]
    fn native_period_precedes_instant_and_null_is_not_skipped() {
        let s = column(-1., &[0., 1., N, N, 100., 3., 0., 100., 200., N, N, N]);
        assert_eq!(s.sample(0.), 3.);
        assert_eq!(s.sample(99.), 3.);
        assert_eq!(s.sample(100.), 1.);
        assert!(s.sample(200.).is_nan());
    }

    #[test]
    fn interpolation_requires_contiguous_instant_knots() {
        let missing = column(INSTANT, &[3., N, 4., 2., 7.]);
        assert!(missing.temperature(0., 2. * HOUR, 4. * HOUR).is_none());
        let gap = column(-1., &[0., 3., N, N, HOUR, 4., N, N, 3. * HOUR, 6., N, N]);
        assert!(gap.temperature(0., HOUR, 3. * HOUR).is_none());
        let good = column(-1., &[0., 3., N, N, HOUR / 2., 1., N, N, HOUR, 3., N, N]);
        assert_eq!(
            good.temperature(HOUR / 4., HOUR / 2., HOUR),
            Some((1., [1., HOUR / 2.], [3., HOUR]))
        );
        let hourly = column(INSTANT, &[3., 1., 3.]);
        assert_eq!(
            hourly.temperature(0., HOUR / 2., 2. * HOUR),
            Some((2., [1., HOUR], [3., 0.]))
        );
    }
}
