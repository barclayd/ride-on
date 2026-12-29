//! Decisions are independent of the delivery transaction. Only acceptance
//! advances the notification reference. Observed crossings survive retries.
use super::*;
use wasm_bindgen::prelude::wasm_bindgen;
pub(super) mod evidence;
use evidence::{evidence, Evidence};

const HOUR: f64 = 3_600_000.;
fn time(instant: &Value) -> f64 {
    js_sys::Date::new(instant).get_time()
}

fn observed(reference: &Value) -> Value {
    obj! {"failures"=>get(reference,"failures"),"known"=>get(reference,"standardsKnown")}
}

#[wasm_bindgen(js_name=monitorReference)]
pub async fn reference(host: Value, snapshot: Value, at: Value) -> Result {
    Ok(evidence(&host, &snapshot, &at).await?.reference)
}

#[wasm_bindgen(js_name=initialMonitorState)]
pub async fn initial(host: Value, snapshot: Value, at: Value) -> Result {
    let reference = reference(host, snapshot, at).await?;
    Ok(obj! {
        "reference"=>&reference,"observed"=>observed(&reference),"pendingBreaches"=>Array::new(),
        "lastNotifiedAt"=>Value::NULL,"unavailableSince"=>Value::NULL,"outageNotified"=>false,"summaryDone"=>false
    })
}

#[wasm_bindgen(js_name=acceptAlert)]
pub fn accept(state: &Value, alert: &Value, at: &Value) -> Result {
    let reference = get(alert, "reference");
    let sent = array(&get(alert, "newlyFailing"))?;
    let reasons = array(&get(alert, "reasons"))?;
    let pending = array(&get(state, "pendingBreaches"))?
        .iter()
        .filter(|f| !sent.includes(f, 0))
        .collect::<Array>();
    let outage = if reasons.includes(&"unavailable".into(), 0) {
        true
    } else if reasons.includes(&"available_again".into(), 0) {
        false
    } else {
        get(state, "outageNotified").is_truthy()
    };
    let done =
        get(state, "summaryDone").is_truthy() || reasons.includes(&"evening_summary".into(), 0);
    Ok(extend(
        state,
        &obj! {
            "lastNotifiedAt"=>if reference.is_truthy(){at.clone()}else{get(state,"lastNotifiedAt")},
            "reference"=>coalesce(reference,get(state,"reference")),"pendingBreaches"=>pending,
            "outageNotified"=>outage,"summaryDone"=>done
        },
    ))
}

struct Triggers {
    rain: bool,
    wind: bool,
    cold: bool,
    better: bool,
}
impl Triggers {
    fn from(value: &Value) -> Self {
        let enabled = |key| get(value, key).as_bool().unwrap_or(true);
        Self {
            rain: enabled("rain"),
            wind: enabled("wind"),
            cold: enabled("cold"),
            better: enabled("betterTime"),
        }
    }
    fn enabled(&self, standard: &Value) -> bool {
        if standard == "maximumPrecipitationProbability"
            || standard == "maximumPrecipitationRateMmH"
        {
            self.rain
        } else if standard == "maximumGustKph" {
            self.wind
        } else if standard == "minimumTemperatureC" {
            self.cold
        } else {
            true
        }
    }
}

fn quiet(state: Value) -> Value {
    obj! {"state"=>state,"alert"=>Value::NULL}
}

// An unavailable forecast can trigger the evening summary, or a single
// warning after an hour of stale evidence within a day of departure.
fn outage(input: &Value, state: Value, summary: bool, reasons: Array) -> Result {
    let at = get(input, "at");
    let stale = get(input, "staleSince");
    let mut since = get(&state, "unavailableSince");
    if !since.is_truthy() {
        since = if stale.is_truthy() && stale.lt(&at) {
            stale
        } else {
            at.clone()
        };
        set(&state, "unavailableSince", &since);
    }
    let warn = !get(&state, "outageNotified").is_truthy()
        && time(&get(input, "departure")) - time(&at) <= 24. * HOUR
        && time(&at) - time(&since) >= HOUR;
    if !summary && !warn {
        return Ok(quiet(state));
    }
    reasons.push(&"unavailable".into());
    let alert = obj! {
        "reasons"=>reasons,"reference"=>Value::NULL,"score"=>Value::NULL,"scoreDelta"=>Value::NULL,
        "newlyFailing"=>Array::new(),"recovered"=>Array::new(),"remainingFailures"=>Array::new(),
        "alternative"=>Value::NULL,"lastSuccessAt"=>get(input,"lastSuccessAt")
    };
    Ok(obj! {"state"=>state,"alert"=>alert})
}

fn option_summary(current: &Value, option: &Value) -> Result {
    let id = get(option, "routeId");
    let candidate = get(option, "candidate");
    let routes = array(&get(&get(current, "context"), "routes"))?;
    let route = routes
        .iter()
        .find(|r| get(r, "id") == id)
        .unwrap_or(Value::NULL);
    Ok(
        obj! {"routeId"=>id,"routeName"=>coalesce(get(&route,"name"),"Another route".into()),
        "departureAt"=>get(&candidate,"departureAt"),"score"=>get(&candidate,"score")},
    )
}

struct Changes {
    new: Array,
    recovered: Array,
    remaining: Array,
}
fn changes(
    state: &Value,
    before: &Value,
    reference: &Value,
    triggers: &Triggers,
) -> Result<Changes> {
    let failures = array(&get(reference, "failures"))?;
    let known = get(reference, "standardsKnown").is_truthy();
    let observed_before = get(state, "observed");
    let observed_failures = array(&get(&observed_before, "failures"))?;
    let mut pending = array(&get(state, "pendingBreaches"))?;
    let new = Array::new();
    if get(&observed_before, "known").is_truthy() {
        let crossed = failures
            .iter()
            .filter(|f| !observed_failures.includes(f, 0))
            .collect::<Array>();
        pending = pending.concat(&crossed);
    }
    for f in pending.iter() {
        if triggers.enabled(&f) && failures.includes(&f, 0) && !new.includes(&f, 0) {
            new.push(&f);
        }
    }
    set(state, "pendingBreaches", &new);
    set(state, "observed", observed(reference));
    let recovered = Array::new();
    if known {
        // Disabled standards follow the weather without moving the score
        // reference. Unknown evidence must never count as recovery.
        if get(before, "standardsKnown").is_truthy() {
            let old = array(&get(before, "failures"))?;
            let retained = Array::new();
            for f in old.iter() {
                if triggers.enabled(&f) {
                    retained.push(&f);
                    if !failures.includes(&f, 0) {
                        recovered.push(&f);
                    }
                }
            }
            for f in failures.iter().filter(|f| !triggers.enabled(f)) {
                retained.push(&f);
            }
            retained.sort();
            set(before, "failures", retained);
        } else {
            set(before, "failures", &failures);
            set(before, "standardsKnown", true);
        }
    }
    let remaining = failures.iter().filter(|f| triggers.enabled(f)).collect();
    Ok(Changes {
        new,
        recovered,
        remaining,
    })
}

#[wasm_bindgen(js_name=decideAlert)]
pub async fn decide(host: Value, input: Value) -> Result {
    let at = get(&input, "at");
    let departure = get(&input, "departure");
    let state = extend(&get(&input, "state"), &obj! {});
    if at.ge(&departure) {
        return Ok(quiet(state));
    }
    let due = call!(host, "summaryAt", &departure, get(&input, "timeZone"))?;
    let summary =
        !get(&state, "summaryDone").is_truthy() && get(&input, "createdAt").le(&due) && at.ge(&due);
    let reasons = Array::new();
    let add = |reason: &str| {
        reasons.push(&reason.into());
    };
    if summary {
        add("evening_summary")
    }
    let current = get(&input, "current");
    if !current.is_truthy() {
        return outage(&input, state, summary, reasons);
    }
    let triggers = Triggers::from(&get(&input, "triggers"));
    let Evidence {
        reference,
        conditions,
        option,
    } = evidence(&host, &current, &at).await?;
    let previous = get(&state, "reference");
    let before = if get(&reference, "contextKey") != get(&previous, "contextKey") {
        set(&state, "observed", observed(&reference));
        set(&state, "pendingBreaches", Array::new());
        extend(&reference, &obj! {})
    } else {
        extend(&previous, &obj! {})
    };
    set(&state, "reference", &before);
    // A change of supplemental coverage rebases the score only. Independent
    // minimum, rain and temperature crossings are still actionable.
    if get(&before, "roadScoringApplied") != get(&reference, "roadScoringApplied")
        || get(&before, "adaptation") != get(&reference, "adaptation")
    {
        for key in ["adaptation", "roadScoringApplied", "score", "alternative"] {
            set(&before, key, get(&reference, key));
        }
    }
    let changes = changes(&state, &before, &reference, &triggers)?;
    for (key, on) in [("rainLikely", triggers.rain), ("feelsCold", triggers.cold)] {
        if !on || null(get(&before, key)).is_null() || get(&reference, key) == false {
            set(&before, key, get(&reference, key));
        }
    }
    let alternative = get(&reference, "alternative");
    if !triggers.better {
        set(&before, "alternative", &alternative);
    }
    let score = number(&get(&reference, "score"))?;
    let delta = js_sys::Math::round((score - number(&get(&before, "score"))?) * 1000.) / 1000.;
    let last = get(&state, "lastNotifiedAt");
    let gap = !last.is_truthy() || time(&at) - time(&last) >= number(&get(&host, "cooldown"))?;
    set(&state, "unavailableSince", Value::NULL);
    if get(&state, "outageNotified").is_truthy() {
        add("available_again")
    }
    if changes.new.length() != 0 {
        add("minimum_breach")
    }
    let crossed = |key| get(&before, key) == false && get(&reference, key) == true;
    let rain = triggers.rain && crossed("rainLikely");
    let cold = triggers.cold && crossed("feelsCold");
    if rain {
        add("rain_likely")
    }
    if cold {
        add("feels_cold")
    }
    if gap || reasons.length() != 0 {
        if delta.abs() >= 5. {
            add(if delta > 0. {
                "score_improved"
            } else {
                "score_worsened"
            })
        }
        if changes.recovered.length() != 0 {
            add("minimum_recovery")
        }
        if triggers.better && alternative.is_truthy() && alternative != get(&before, "alternative")
        {
            add("better_option")
        }
    }
    if !alternative.is_truthy() {
        set(&before, "alternative", Value::NULL);
    }
    if reasons.length() == 0 {
        return Ok(quiet(state));
    }
    let alert = obj! {
        "reasons"=>reasons,"reference"=>reference,"score"=>score,"scoreDelta"=>delta,"newlyFailing"=>changes.new,
        "recovered"=>changes.recovered,"remainingFailures"=>changes.remaining,
        "alternative"=>if triggers.better&&option.is_truthy(){option_summary(&current,&option)?}else{Value::NULL},
        "lastSuccessAt"=>get(&input,"lastSuccessAt"),
        "rain"=>if rain{get(&conditions,"rain")}else{Value::NULL},
        "cold"=>if cold{get(&conditions,"cold")}else{Value::NULL}
    };
    Ok(obj! {"state"=>state,"alert"=>alert})
}
