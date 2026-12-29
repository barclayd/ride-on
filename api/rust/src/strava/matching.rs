//! Distance-based approach and heading checks for Strava route coverage.
//! A recorded piece can support only one planned piece in each direction.
use super::*;
use crate::routes::geometry::{coordinates, decode, dot, lerp, subtract, Grid, Vector};
use wasm_bindgen::prelude::*;

struct Piece {
    mid: Vector,
    heading: Vector,
    length: f64,
}

fn sample(raw: &[f64], activity: bool, cosine: f64) -> Option<Vec<Piece>> {
    if !(4..=200_000).contains(&raw.len()) {
        return None;
    }
    let mut points = coordinates(raw);
    let mut previous = points.next()?;
    let mut start = previous.vector();
    let mut accumulated = 0.;
    let mut result = Vec::new();
    for point in points {
        let mut length = previous.metres(point);
        if !length.is_finite() || (activity && length > 500.) {
            return None;
        }
        if length < 0.01 {
            previous = point;
            continue;
        }
        let mut from = previous.vector();
        let to = point.vector();
        previous = point;
        // A U-turn must remain a boundary. Its short chord would otherwise
        // hide some of the travelled path.
        let incoming = subtract(from, start);
        let outgoing = subtract(to, from);
        if accumulated > 0.1
            && dot(incoming, incoming) > 0.01
            && dot(incoming, outgoing)
                < cosine * (dot(incoming, incoming) * dot(outgoing, outgoing)).sqrt()
        {
            result.push(Piece {
                mid: lerp(start, from, 0.5),
                heading: incoming,
                length: accumulated,
            });
            if result.len() > 60_000 {
                return None;
            }
            start = from;
            accumulated = 0.;
        }
        while accumulated + length >= 10. {
            let used = 10. - accumulated;
            let end = lerp(from, to, used / length);
            let heading = subtract(end, start);
            if dot(heading, heading) > 0.01 {
                result.push(Piece {
                    mid: lerp(start, end, 0.5),
                    heading,
                    length: 10.,
                });
                if result.len() > 60_000 {
                    return None;
                }
            }
            from = end;
            start = end;
            length -= used;
            accumulated = 0.;
        }
        accumulated += length;
    }
    if accumulated > 0.1 {
        let end = previous.vector();
        let heading = subtract(end, start);
        if dot(heading, heading) > 0.01 {
            result.push(Piece {
                mid: lerp(start, end, 0.5),
                heading,
                length: accumulated,
            });
        }
    }
    (!result.is_empty()).then_some(result)
}

struct Activity {
    recorded: Vec<Piece>,
    grid: Grid<25>,
    used: Vec<[u16; 3]>,
    work: u32,
    cosine: f64,
}
impl Activity {
    fn new(raw: &[f64]) -> Option<Self> {
        let cosine = js_sys::Math::cos(std::f64::consts::PI / 6.);
        let recorded = sample(raw, true, cosine)?;
        let mut grid = Grid::new();
        for (i, piece) in recorded.iter().enumerate() {
            grid.insert(piece.mid, i)
        }
        let used = vec![[0; 3]; recorded.len()];
        Some(Self {
            recorded,
            grid,
            used,
            work: 0,
            cosine,
        })
    }

    fn coverage(&mut self, planned: &[Piece], stamp: u16) -> Option<(f64, &'static str)> {
        let mut covered = [0_f64; 3];
        let mut length = 0.;
        for piece in planned {
            self.work += 1;
            if self.work > 500_000 {
                return None;
            }
            length += piece.length;
            // Select the same three winners as the original sorted candidate
            // list in a single pass. Equal distances favour the lower index.
            let mut best = [(f64::INFINITY, usize::MAX); 3];
            self.grid
                .visit(piece.mid, |i| {
                    self.work += 1;
                    if self.work > 500_000 {
                        return Err(());
                    }
                    let other = &self.recorded[i];
                    let delta = subtract(other.mid, piece.mid);
                    let distance = dot(delta, delta);
                    if distance > 144. {
                        return Ok(());
                    }
                    let heading = dot(piece.heading, other.heading);
                    if heading.abs()
                        < self.cosine
                            * (dot(piece.heading, piece.heading)
                                * dot(other.heading, other.heading))
                            .sqrt()
                    {
                        return Ok(());
                    }
                    for mode in [usize::from(heading < 0.), 2] {
                        if self.used[i][mode] != stamp && (distance, i) < best[mode] {
                            best[mode] = (distance, i);
                        }
                    }
                    Ok(())
                })
                .ok()?;
            for (mode, (_, i)) in best.into_iter().enumerate() {
                if i != usize::MAX {
                    self.used[i][mode] = stamp;
                    covered[mode] += piece.length.min(self.recorded[i].length);
                }
            }
        }
        let oriented = covered[0].max(covered[1]);
        let mixed = covered[2] > oriented + length * 0.05;
        let matched = if mixed { covered[2] } else { oriented };
        let fraction = ((matched / length * 1e6).round() / 1e6).min(1.);
        let direction = if mixed {
            "mixed"
        } else if covered[1] > covered[0] {
            "reverse"
        } else {
            "forward"
        };
        Some((fraction, direction))
    }
}

#[wasm_bindgen(js_name=activityCoverage)]
pub fn activity_coverage(raw: &[f64], routes: Array, threshold: f64) -> Result {
    let candidates = Array::new();
    let Some(mut activity) = Activity::new(raw) else {
        return Ok(obj! {"candidates"=>candidates,"complete"=>false});
    };
    let mut complete = routes.length() <= 1000;
    for (i, record) in routes.iter().take(1000).enumerate() {
        let route = get(&record, "route");
        let Some(planned) = decode(&get(&route, "geometry"))
            .ok()
            .and_then(|raw| sample(&raw, false, activity.cosine))
        else {
            complete = false;
            continue;
        };
        let Some((fraction, direction)) = activity.coverage(&planned, (i + 1) as u16) else {
            complete = false;
            break;
        };
        if fraction >= threshold {
            let distance = number(&get(&route, "distanceM"))?;
            candidates.push(&obj!{
                "routeId"=>get(&route,"id"),"routeName"=>get(&route,"name"),"routeVersion"=>get(&record,"version"),
                "routeDistanceM"=>distance,"coverageFraction"=>fraction,"matchedDistanceM"=>distance*fraction,"direction"=>direction
            });
        }
    }
    Ok(obj! {"candidates"=>candidates,"complete"=>complete})
}

#[wasm_bindgen(js_name=activityDecision)]
pub fn decide(sorted: Array, complete: bool, automatic: f64, version: Value) -> Result {
    let first = sorted.get(0);
    let second = sorted.get(1);
    let coverage = |row: &Value| get(row, "coverageFraction").as_f64().unwrap_or_default();
    let ambiguous = second.is_truthy()
        && (coverage(&second) >= automatic || coverage(&first) - coverage(&second) < 0.05);
    let mixed = get(&first, "direction") == "mixed";
    let partial = first.is_truthy() && coverage(&first) < automatic;
    let confirmed = first.is_truthy() && complete && !ambiguous && !partial && !mixed;
    let status = if confirmed {
        "matched"
    } else if first.is_truthy() {
        "suggested"
    } else if complete {
        "unmatched"
    } else {
        "unavailable"
    };
    let reason = if !complete {
        Some("incomplete_geometry")
    } else if ambiguous {
        Some("multiple_routes")
    } else if mixed {
        Some("mixed_direction")
    } else if partial {
        Some("partial_route")
    } else {
        None
    };
    Ok(obj! {
        "matcherVersion"=>version,"status"=>status,"reason"=>reason.map_or(Value::NULL,Value::from_str),
        "primaryRouteId"=>if confirmed{get(&first,"routeId")}else{Value::NULL},
        "assessmentComplete"=>complete,"candidates"=>sorted.slice(0,50)
    })
}
