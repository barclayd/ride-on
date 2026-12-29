//! Complete hourly Apple forecasts, one route-day per call. The caller owns
//! the clock, site selection, policy, rounding and the detailed winners pass.
//! Input is packed by batch.mjs. All offsets are in f64s, including on Wasm.
const HOUR: f64 = 3_600_000.;
const HEADER: usize = 17;
const LEG: usize = 7;
const SAMPLE: usize = 8;
pub const TOTALS: usize = 13;

#[inline]
fn unit(x: f64) -> f64 {
    x.clamp(0., 1.)
}

struct Wind {
    head: f64,
    cross: f64,
    gust: f64,
    sensitivity: f64,
}

#[inline]
fn approach(speed: f64, ideal: f64, comfort: f64) -> f64 {
    let start = ideal.min(comfort);
    unit((speed - start) / (comfort - start).max(1.))
}

impl Wind {
    #[inline]
    fn exposure(&self, head: f64, cross: f64, gust: f64) -> [f64; 4] {
        let adverse = if head >= 0. {
            gust
        } else {
            gust * (cross / (head * head + cross * cross).sqrt())
        };
        let h = 0.15 * approach(head, 5., self.head) + 0.45 * unit((head - self.head) / 20.);
        let excess = unit((cross - self.cross) / 20.);
        let c = self.sensitivity.min(1.) * 0.15 * approach(cross, 5., self.cross)
            + 0.35 * self.sensitivity * (excess * excess.sqrt());
        let g = 0.08 * approach(adverse, 10., self.gust) + 0.3 * unit((adverse - self.gust) / 40.);
        let assistance = unit((-head - 5.) / 8.);
        [
            1. - unit(h + c + g),
            assistance,
            unit(assistance * 8. / 3.),
            unit((head - 5.) / 8.),
        ]
    }
}

struct Thermal {
    min: f64,
    max: f64,
    half: f64,
    correction: f64,
    high: bool,
}

impl Thermal {
    #[inline]
    fn loss(&self, outside: f64) -> f64 {
        outside / 10. + ((self.half + outside - 10.).max(0.).powi(2) - self.correction) / 400.
    }

    #[inline]
    fn comfort(&self, c: f64) -> (f64, f64) {
        if c < self.min {
            let deficit = self.min - c;
            let loss = self.loss(deficit);
            if self.high {
                return (1., loss + 0.8 * (1. - (-deficit / 1.2).exp()));
            }
            (1. - loss, 0.)
        } else if c > self.max {
            (1. - self.loss(c - self.max), 0.)
        } else {
            (1., 0.)
        }
    }
}

#[inline]
fn temperature(site: &[[f64; SAMPLE]], elapsed: f64, i: usize) -> f64 {
    let a = site[i][0];
    let dt = elapsed - i as f64 * HOUR;
    if dt == 0. {
        a
    } else {
        a + (site[i + 1][0] - a) * dt / HOUR
    }
}

/// Reuse the output allocation. Each departure accumulates in route order,
/// keeping only the previous wind vector and the thirteen scalar reductions.
pub fn score(input: &[f64], output: &mut [f64]) {
    let (
        &[count, legs, hours, origin, t, w, d, c, s, min, max, high, intervals, head, cross, gust, sensitivity],
        body,
    ) = input.split_first_chunk::<HEADER>().unwrap();
    let (departures, body) = body.split_at(count as usize);
    let (geometry, data) = body.split_at(legs as usize * LEG);
    let (geometry, _) = geometry.as_chunks::<LEG>();
    let (data, rest) = data.as_chunks::<SAMPLE>();
    assert!(rest.is_empty());
    assert_eq!(output.len(), TOTALS * departures.len());
    let total = t + w + d + c + s;
    let wind = Wind {
        head,
        cross,
        gust,
        sensitivity,
    };
    let half = max - (min + max) / 2.;
    let thermal = Thermal {
        min,
        max,
        half,
        correction: (half - 10.).max(0.).powi(2),
        high: high != 0.,
    };
    let hours = hours as usize;
    for (&departure, out) in departures.iter().zip(output.chunks_exact_mut(TOTALS)) {
        let mut low = f64::INFINITY;
        let mut peak = f64::NEG_INFINITY;
        let (mut gust_max, mut rate_max, mut chance_max) = (0_f64, 0_f64, 0_f64);
        let (mut nonwind, mut worst, mut exposure, mut penalty) = (0., f64::INFINITY, 0., 0.);
        let (mut assist, mut aligned, mut opposed, mut distance) = (0., 0., 0., 0.);
        let mut previous = [f64::NAN; 3];
        let mut vector = [0.; 4];
        for &[index, start, midpoint, end, length, cos, sin] in geometry {
            let offset = index as usize * hours;
            let site = &data[offset..offset + hours];
            // Add to the absolute clock before subtraction, matching JS rounding.
            let a = (departure + start) - origin;
            let at = (departure + midpoint) - origin;
            let b = (departure + end) - origin;
            let left = (a / HOUR) as usize;
            let i = (at / HOUR) as usize;
            let right = (b / HOUR) as usize;
            let first = temperature(site, a, left);
            let last = temperature(site, b, right);
            low = low.min(first.min(last));
            peak = peak.max(first.max(last));
            for knot in &site[left + 1..right + 1] {
                low = low.min(knot[0]);
                peak = peak.max(knot[0]);
            }
            let nearest = i + usize::from(at - i as f64 * HOUR > HOUR / 2.);
            let [_, north, east, _, _, _, _, sky] = site[nearest];
            let [_, _, _, gust, rate, chance, cloud, _] = site[i];
            // Resolve both vectors once during packing. Project along and
            // across the route with two dot products for every arrival.
            let head = north * cos + east * sin;
            let cross = (east * cos - north * sin).abs();
            let key = [head, cross, gust];
            if key != previous {
                previous = key;
                vector = wind.exposure(head, cross, gust);
            }
            let (blend, cold) = thermal.comfort(temperature(site, at, i));
            let dry = 1. - unit(0.8 * chance + 0.2 * unit(rate / 2.));
            let sun = match sky {
                1. => 1.,
                2. => intervals,
                _ => 0.,
            };
            let comfort = (t * blend + d * dry + c * (1. - cloud) + s * sun) / total;
            gust_max = gust_max.max(gust);
            rate_max = rate_max.max(rate);
            chance_max = chance_max.max(chance);
            nonwind += comfort * length;
            worst = worst.min(comfort);
            exposure += vector[0] * length;
            penalty += cold * length;
            assist += vector[1] * length;
            aligned += vector[2] * length;
            opposed += vector[3] * length;
            distance += length;
        }
        out.copy_from_slice(&[
            low, peak, gust_max, rate_max, chance_max, nonwind, worst, exposure, penalty, assist,
            aligned, opposed, distance,
        ]);
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use std::cell::RefCell;
    thread_local! {
        static BUFFER: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
    }

    // JS fills the input prefix directly. The output suffix lives until the
    // next synchronous call. No allocation or pointer arithmetic inside run.
    #[no_mangle]
    pub extern "C" fn reserve(words: usize) -> *mut f64 {
        BUFFER.with_borrow_mut(|buf| {
            buf.resize(words, 0.);
            buf.as_mut_ptr()
        })
    }

    #[no_mangle]
    pub extern "C" fn run(input_words: usize) {
        BUFFER.with_borrow_mut(|buf| {
            let (input, out) = buf.split_at_mut(input_words);
            super::score(input, out);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one_leg(departures: &[f64], leg: [f64; LEG], samples: &[[f64; SAMPLE]]) -> Vec<f64> {
        let mut input = vec![
            departures.len() as f64,
            1.,
            samples.len() as f64,
            0.,
            0.3,
            0.2,
            0.5,
            0.,
            0.,
            16.,
            24.,
            0.,
            0.7,
            15.,
            20.,
            35.,
            1.,
        ];
        input.extend(departures);
        input.extend(leg);
        input.extend(samples.as_flattened());
        let mut result = vec![0.; TOTALS * departures.len()];
        score(&input, &mut result);
        result
    }

    #[test]
    fn tie_uses_earlier_wind_but_period_changes_at_the_hour() {
        let samples = [
            [18., -15., 0., 20., 0., 0.2, 0., 1.],
            [18., 15., 0., 40., 1., 0.8, 0., 2.],
            [18., 15., 0., 40., 1., 0.8, 0., 2.],
        ];
        let result = one_leg(
            &[0., 1., HOUR / 2.],
            [0., 0., HOUR / 2., HOUR, 500., 1., 0.],
            &samples,
        );
        let (rows, _) = result.as_chunks::<TOTALS>();
        assert_eq!(rows[0][9], 500.);
        assert_eq!(rows[1][9], 0.);
        assert_eq!(rows[1][2..5], [20., 0., 0.2]);
        assert_eq!(rows[2][2..5], [40., 1., 0.8]);
    }

    #[test]
    fn extrema_include_interior_knots_and_final_sample() {
        let mut samples = [[0.; SAMPLE]; 3];
        samples[0][0] = 10.;
        samples[1][0] = 38.;
        samples[2][0] = 20.;
        let result = one_leg(
            &[0.],
            [0., HOUR / 4., HOUR * 1.125, HOUR * 2., 500., 1., 0.],
            &samples,
        );
        assert_eq!(result[..2], [17., 38.]);
        assert_eq!(result[12], 500.);
    }

    #[test]
    fn high_sensitivity_does_not_charge_cold_twice() {
        let mut profile = Thermal {
            min: 16.,
            max: 24.,
            half: 4.,
            correction: 0.,
            high: false,
        };
        assert_eq!(profile.comfort(11.), (0.5, 0.));
        profile.high = true;
        let (blend, cost) = profile.comfort(11.);
        assert_eq!(blend, 1.);
        assert!(cost > 0.5);
        assert_eq!(profile.comfort(29.), (0.5, 0.));
    }
}
