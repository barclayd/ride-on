//! Walk-forward evaluation of retrospective comfort. The previous fit replayed
//! all eligible examples at every step. Keep the six-by-seven normal equations
//! and support statistics, and solve a copy before adding the held-out ride.
use super::*;
use js_sys::Float64Array;
use wasm_bindgen::prelude::*;

const FACTORS: [&str; 5] = ["cold", "heat", "wind", "rain", "shade"];
const WIDTH: usize = 12; // see encodeLearning in rides/learning.ts
type Matrix = [[f64; 7]; 6];

#[derive(Clone, Copy)]
struct Support {
    count: u32,
    weight: f64,
    min: f64,
    max: f64,
}

impl Support {
    fn confidence(self) -> f64 {
        if self.count >= 5 && self.max - self.min >= 0.2 {
            (self.weight / (self.weight + 20.)).min(0.75)
        } else {
            0.
        }
    }
}

struct Model {
    matrix: Matrix,
    support: [Support; 5],
    count: u32,
}

impl Model {
    fn new() -> Self {
        let mut matrix = [[0.; 7]; 6];
        for (i, row) in matrix.iter_mut().enumerate() {
            row[i] = 12.;
        }
        Self {
            matrix,
            support: [Support {
                count: 0,
                weight: 0.,
                min: 1.,
                max: 0.,
            }; 5],
            count: 0,
        }
    }

    fn observe(&mut self, x: &[f64; 6], weight: f64, residual: f64) {
        for (row, &feature) in self.matrix.iter_mut().zip(x) {
            let weighted = weight * feature;
            for (cell, &value) in row.iter_mut().zip(x) {
                *cell += weighted * value;
            }
            row[6] += weighted * residual;
        }
        for (support, &value) in self.support.iter_mut().zip(&x[1..]) {
            support.min = support.min.min(value);
            support.max = support.max.max(value);
            if value >= 0.1 {
                support.count += 1;
                support.weight += weight;
            }
        }
        self.count += 1;
    }

    fn adjustments(&self) -> [f64; 5] {
        // The ridge prior makes every prefix positive definite. Keep the
        // original elimination order so existing floating-point scores replay.
        let mut matrix = self.matrix;
        for i in 0..6 {
            let divisor = matrix[i][i];
            for value in &mut matrix[i][i..] {
                *value /= divisor
            }
            let pivot = matrix[i];
            for (k, row) in matrix.iter_mut().enumerate() {
                if k == i {
                    continue;
                }
                let scale = row[i];
                for j in i..7 {
                    row[j] -= scale * pivot[j];
                }
            }
        }
        std::array::from_fn(|i| {
            let confidence = self.support[i].confidence();
            if confidence > 0. {
                (matrix[i + 1][6] * 100.).clamp(-10., 10.) * confidence
            } else {
                0.
            }
        })
    }
}

#[derive(Default)]
struct Evaluation {
    baseline_error: f64,
    personal_error: f64,
    count: u32,
}

impl Evaluation {
    fn hold_out(&mut self, model: &Model, x: &[f64; 6], baseline: f64, rating: f64) {
        let adjustment = x[1..]
            .iter()
            .zip(model.adjustments())
            .fold(0., |sum, (factor, points)| sum + factor * points);
        let prediction = (baseline * 100. + adjustment.clamp(-10., 10.)).clamp(0., 100.);
        let target = (rating - 1.) * 25.;
        self.baseline_error += (baseline * 100. - target).abs();
        self.personal_error += (prediction - target).abs();
        self.count += 1;
    }
    fn json(&self) -> Value {
        let mean = |sum: f64| {
            if self.count > 0 {
                Value::from(sum / f64::from(self.count))
            } else {
                Value::NULL
            }
        };
        obj! {
            "kind"=>"retrospective-walk-forward","prospectiveForecastValidation"=>false,
            "evaluatedRideCount"=>self.count,"baselineMeanAbsoluteError"=>mean(self.baseline_error),
            "personalisedMeanAbsoluteError"=>mean(self.personal_error)
        }
    }
}

// Also called directly by the model's TypeScript contract tests.
#[wasm_bindgen(js_name=comfortProfile)]
pub fn comfort_profile(examples: &[f64], enabled: bool) -> Result {
    let mut model = Model::new();
    let mut evaluation = Evaluation::default();
    for row in examples.chunks(WIDTH) {
        let &[cold, heat, wind, rain, shade, baseline, rating, quality, include, followed, approximate, confounded] =
            row
        else {
            return Err("Invalid learning example".into());
        };
        if include == 0. || rating == 0. || followed == 0. || quality <= 0. {
            continue;
        }
        let x = [1., cold, heat, wind, rain, shade];
        if enabled && model.count >= 5 {
            evaluation.hold_out(&model, &x, baseline, rating);
        }
        let weight = quality
            * if approximate != 0. { 0.5 } else { 1. }
            * if confounded != 0. { 0.25 } else { 1. };
        model.observe(&x, weight, (rating - 1.) / 4. - baseline);
    }
    // Disabled accounts retain their evidence counts, with no adjustment.
    let points = if enabled {
        model.adjustments()
    } else {
        [0.; 5]
    };
    let factors = Array::new();
    for (i, name) in FACTORS.iter().enumerate() {
        let support = model.support[i];
        factors.push(&obj! {"factor"=>*name,"evidenceCount"=>support.count,
        "confidence"=>support.confidence(),"adjustmentPoints"=>points[i]});
    }
    Ok(obj! {
        "modelVersion"=>"ride-comfort-shadow-v1","mode"=>"shadow","scoringApplied"=>false,
        "eligibleRideCount"=>model.count,"factors"=>factors,"evaluation"=>evaluation.json()
    })
}

pub(super) async fn read(c: &Request) -> Result {
    // Evidence revisions, settings and feedback count must be from one snapshot.
    let owner = std::slice::from_ref(&c.owner);
    let settings = c.statement(
        "SELECT enabled,reset_at,version FROM ride_learning_settings WHERE owner_id=?",
        owner,
    )?;
    let examples=c.statement("SELECT r.experience_json,w.evidence_json FROM rides r JOIN ride_weather w ON w.owner_id=r.owner_id AND w.ride_id=r.id
        WHERE r.owner_id=?1 AND w.experience_version=r.experience_version AND w.status='ready' AND r.experience_json IS NOT NULL
        AND json_extract(r.experience_json,'$.firstSubmittedAt')>COALESCE((SELECT reset_at FROM ride_learning_settings WHERE owner_id=?1),'')
        ORDER BY COALESCE(json_extract(r.experience_json,'$.timing.startedAt'),r.ridden_on),r.id LIMIT 501",owner)?;
    let count=c.statement("SELECT COUNT(*) AS count FROM rides WHERE owner_id=?1 AND json_extract(experience_json,'$.feedback') IS NOT NULL
        AND json_extract(experience_json,'$.firstSubmittedAt')>COALESCE((SELECT reset_at FROM ride_learning_settings WHERE owner_id=?1),'')",owner)?;
    let batch = task!(c.db, "batch", Array::of3(&settings, &examples, &count))?;
    let settings = rows(&batch, 0)?.get(0);
    let enabled = get(&settings, "enabled") != 0;
    let examples = rows(&batch, 1)?;
    let limited = examples.length() > 500;
    let data = if limited || examples.length() == 0 {
        Vec::new()
    } else {
        call!(c.host, "encodeLearningRows", examples)?
            .dyn_into::<Float64Array>()?
            .to_vec()
    };
    let profile = comfort_profile(&data, enabled)?;
    let reset = get(&settings, "reset_at");
    set(
        &profile,
        "feedbackRideCount",
        get(&rows(&batch, 2)?.get(0), "count"),
    );
    set(&profile, "enabled", enabled);
    set(
        &profile,
        "settingsVersion",
        coalesce(get(&settings, "version"), 0.into()),
    );
    set(
        &profile,
        "resetAt",
        if reset.is_truthy() {
            reset
        } else {
            Value::NULL
        },
    );
    set(
        &profile,
        "status",
        if !enabled {
            "disabled"
        } else if limited {
            "assessment-limit"
        } else {
            "assessed"
        },
    );
    c.json(profile)
}
