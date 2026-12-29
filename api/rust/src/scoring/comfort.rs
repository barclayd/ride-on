use wasm_bindgen::prelude::*;

// Match the runtime's transcendental functions exactly. In particular,
// replacing hypot by sqrt(x*x+y*y) or pow(x,1.5) by x*sqrt(x) changes
// some threshold decisions and the last displayed digit of scores.
#[cfg(target_arch = "wasm32")]
use js_sys::Math::{cos, exp, hypot, pow, sin};
#[cfg(not(target_arch = "wasm32"))]
use native::*;
#[cfg(not(target_arch = "wasm32"))]
mod native {
    pub fn cos(x: f64) -> f64 {
        x.cos()
    }
    pub fn sin(x: f64) -> f64 {
        x.sin()
    }
    pub fn exp(x: f64) -> f64 {
        x.exp()
    }
    pub fn hypot(x: f64, y: f64) -> f64 {
        x.hypot(y)
    }
    pub fn pow(x: f64, y: f64) -> f64 {
        x.powf(y)
    }
}

#[inline]
pub(super) fn unit(x: f64) -> f64 {
    x.clamp(0., 1.)
}

pub(super) struct Temperature {
    pub min: f64,
    pub max: f64,
    half: f64,
    correction: f64,
    high: bool,
}

pub(super) struct Thermal {
    pub comfort: f64,
    pub blend: f64,
    pub cold: f64,
    pub extra: f64,
}

impl Temperature {
    pub fn new(min: f64, max: f64, high: bool) -> Self {
        let half = max - (min + max) / 2.;
        Self {
            min,
            max,
            half,
            correction: (half - 10.).max(0.).powi(2),
            high,
        }
    }

    pub fn adjustment(&self, normal_max: f64) -> f64 {
        if normal_max.is_nan() {
            0.
        } else {
            ((self.min - normal_max) * 0.5).clamp(0., 6.)
        }
    }

    // Subtract the loss already present at the boundary so wide and
    // zero-width ranges join continuously at full comfort.
    #[inline]
    fn loss(&self, outside: f64) -> f64 {
        outside / 10. + ((self.half + outside - 10.).max(0.).powi(2) - self.correction) / 400.
    }

    #[inline]
    pub fn evaluate(&self, air: f64, effective_min: f64) -> Thermal {
        if air < effective_min {
            let deficit = effective_min - air;
            let base = self.loss(deficit);
            if self.high {
                let extra = 0.8 * (1. - exp(-deficit / 1.2));
                let cold = base + extra;
                // Charge cold exposure by distance only, outside the
                // mean/worst blend. Only the displayed comfort is bounded.
                return Thermal {
                    comfort: unit(1. - cold / 1.8),
                    blend: 1.,
                    cold,
                    extra,
                };
            }
            return Thermal {
                comfort: unit(1. - base),
                blend: 1. - base,
                cold: 0.,
                extra: 0.,
            };
        }
        let blend = if air > self.max {
            1. - self.loss(air - self.max)
        } else {
            1.
        };
        Thermal {
            comfort: unit(blend),
            blend,
            cold: 0.,
            extra: 0.,
        }
    }
}

#[wasm_bindgen(js_name = thermalComfort)]
pub fn thermal_comfort(air: f64, min: f64, max: f64, high: bool, normal: f64) -> Vec<f64> {
    let t = Temperature::new(min, max, high);
    let adjustment = t.adjustment(normal);
    let effective = min - adjustment;
    let v = t.evaluate(air, effective);
    vec![v.comfort, v.blend, v.cold, v.extra, effective, adjustment]
}

#[wasm_bindgen(js_name = coolingLoss)]
pub fn cooling_loss(air: f64, recent: f64, minimum: f64, maximum: f64, share: f64) -> f64 {
    let drop = maximum.min(recent) - air;
    let mild = 0.03_f64.min(0.2 * share) * unit((drop - 3.) / 5.);
    let cold = 0.1_f64.min(0.65 * share) * unit((drop - 2.) / 6.);
    mild + (cold - mild) * unit((minimum - air) / 4.)
}

// Product screen on the unrounded section maximum, independent of weights.
#[wasm_bindgen(js_name = heatScoreCeiling)]
pub fn heat_ceiling(maximum: f64) -> f64 {
    100. / (1. + ((maximum - 35.).max(0.) / 5.).powi(2))
}

#[derive(Clone, Copy)]
pub(super) struct Wind {
    pub head: f64,
    pub cross: f64,
    pub gust: f64,
    pub sensitivity: f64,
}

#[derive(Clone, Copy, Default)]
pub(super) struct Exposure {
    pub head: f64,
    pub cross: f64,
    pub adverse: f64,
    pub assistance: f64,
    pub comfort: f64,
}

#[inline]
fn approach(speed: f64, ideal: f64, limit: f64) -> f64 {
    let start = ideal.min(limit);
    unit((speed - start) / (limit - start).max(1.))
}

impl Wind {
    #[inline]
    pub fn project(&self, bearing: f64, speed: f64, direction: f64, gust: f64) -> Exposure {
        let angle = ((direction - bearing) * std::f64::consts::PI) / 180.;
        self.exposure(speed * cos(angle), (speed * sin(angle)).abs(), gust)
    }

    #[inline]
    fn exposure(&self, head: f64, cross: f64, gust: f64) -> Exposure {
        // In calm conditions there is no directional evidence of assistance.
        let adverse = if head >= 0. {
            gust
        } else {
            gust * (cross.abs() / hypot(head, cross))
        };
        let h = 0.15 * approach(head, 5., self.head) + 0.45 * unit((head - self.head) / 20.);
        let excess = unit((cross - self.cross) / 20.);
        let c = self.sensitivity.min(1.) * 0.15 * approach(cross, 5., self.cross)
            + 0.35
                * self.sensitivity
                * if excess == 0. || excess == 1. {
                    excess
                } else {
                    pow(excess, 1.5)
                };
        let g = 0.08 * approach(adverse, 10., self.gust) + 0.3 * unit((adverse - self.gust) / 40.);
        Exposure {
            head,
            cross,
            adverse,
            comfort: 1. - unit(h + c + g),
            assistance: unit((-head - 5.) / 8.),
        }
    }
}

#[wasm_bindgen(js_name = windExposure)]
pub fn wind_exposure(
    head: f64,
    cross: f64,
    gust: f64,
    h: f64,
    c: f64,
    g: f64,
    sensitivity: f64,
) -> Vec<f64> {
    let v = Wind {
        head: h,
        cross: c,
        gust: g,
        sensitivity,
    }
    .exposure(head, cross, gust);
    vec![v.comfort, v.adverse, v.assistance]
}

#[wasm_bindgen(js_name = windAssistanceBenefit)]
pub fn wind_assistance_benefit(mean: f64) -> f64 {
    0.1 * mean
}

// The sky-condition IDs in weather/conditions.ts are identifiers, not scores.
#[wasm_bindgen(js_name = sunshineComfort)]
pub fn sunshine_comfort(sky: f64, intervals: f64, normal: f64) -> f64 {
    let base = match sky {
        1. => return 1.,
        2. => intervals,
        3. | 4. | 5. | 6. | 7. | 8. => 0.,
        _ => return f64::NAN,
    };
    if normal.is_nan() || normal >= 0.4 {
        return base;
    }
    let relief = 0.5 * ((0.4 - normal) / (0.4 - 0.25)).min(1.);
    base + (1. - base) * relief
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cold_sensitivity_is_separate_from_the_worst_section_blend() {
        let profile = Temperature::new(16., 24., true);
        let effective = profile.min - profile.adjustment(-1.);
        assert_eq!(effective, 10.);
        let cold = profile.evaluate(5., effective);
        assert_eq!(cold.blend, 1.);
        assert_eq!(cold.cold, 0.5 + cold.extra);
        let hot = profile.evaluate(29., effective);
        assert_eq!(hot.blend, 0.5);
        assert_eq!(hot.cold, 0.);
    }

    #[test]
    fn unknown_sky_remains_unknown_even_during_winter() {
        assert!(sunshine_comfort(0., 0.3, 0.2).is_nan());
        assert_eq!(sunshine_comfort(3., 0.3, 0.2), 0.5);
        assert_eq!(sunshine_comfort(1., 0.3, 0.2), 1.);
    }
}
