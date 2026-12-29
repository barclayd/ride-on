//! Compare the accepted and current forecasts on the same scoring basis.
use super::*;
use wasm_bindgen::prelude::wasm_bindgen;

fn adaptation(candidate: &Value) -> Value {
    get(&get(candidate, "temperatureAssessment"), "adaptation")
}

fn comparable_score(candidate: &Value, same_roads: bool, same_adaptation: bool) -> Result<f64> {
    let mut score = get(candidate, "score");
    if !same_roads {
        score = coalesce(
            get(&get(candidate, "roadConditions"), "unadjustedScore"),
            score,
        );
    }
    let cooling = adaptation(candidate);
    if same_adaptation || get(&cooling, "status") != "complete" {
        return number(&score);
    }
    // At the zero score floor the road penalty can hide some cooling loss.
    let mut loss = get(&cooling, "appliedPenaltyPoints");
    if !same_roads {
        loss = coalesce(get(&cooling, "penaltyBeforeRoads"), loss);
    }
    Ok(number(&score)? + loss.as_f64().unwrap_or_default())
}

fn different(a: &Value, b: &Value) -> Result<bool> {
    if a == b {
        return Ok(false);
    }
    if a.is_undefined() || b.is_undefined() {
        return Ok(true);
    }
    Ok(json(a)? != json(b)?)
}

fn changes(before: &Value, after: &Value) -> Result<Array> {
    let names = Array::new();
    let old = original(before);
    let new = original(after);
    for key in ["preferences", "riding", "weather", "forecast"] {
        if different(&get(&old, key), &get(&new, key))? {
            names.push(&"settings".into());
            break;
        }
    }
    for (key, name) in [
        ("routes", "routes"),
        ("algorithmVersion", "algorithm"),
        ("history", "history"),
    ] {
        if different(&get(before, key), &get(after, key))? {
            names.push(&name.into());
        }
    }
    let old = get(before, "weather");
    let new = get(after, "weather");
    let sources = policy::evidence::sources;
    if different(&get(&old, "selectedSource"), &get(&new, "selectedSource"))?
        || different(&sources(&old)?, &sources(&new)?)?
    {
        names.push(&"weather_source".into());
    }
    if different(&get(&old, "locations"), &get(&new, "locations"))? {
        names.push(&"forecast_evidence".into());
    }
    if get(before, "eligibleDepartures") != get(after, "eligibleDepartures") {
        names.push(&"comparison_options".into());
    }
    Ok(names)
}

fn standards(before: &Value, after: &Value) -> Result<Value> {
    let old = array(&get(&get(before, "standards"), "failures"))?;
    let current = get(after, "standards");
    let failures = Array::new();
    let new = Array::new();
    for item in array(&get(&current, "failures"))?.iter() {
        let key = get(&item, "standard");
        let unit = match string(&key)?.as_str() {
            "minimumTemperatureC" | "maximumTemperatureC" => "C".into(),
            "maximumGustKph" => "km/h".into(),
            "maximumPrecipitationProbability" => "fraction".into(),
            "maximumPrecipitationRateMmH" => "mm/h".into(),
            _ => Value::NULL,
        };
        let failure = extend(&item, &obj! {"unit"=>unit});
        failures.push(&failure);
        if !old.iter().any(|f| get(&f, "standard") == key) {
            new.push(&failure);
        }
    }
    Ok(obj! {"status"=>get(&current,"status"),"failures"=>failures,"newlyFailing"=>new})
}

#[wasm_bindgen(js_name=compareTracking)]
pub fn compare(baseline: &Value, latest: &Value, best: &Value) -> Result {
    let old = get(baseline, "context");
    let new = get(latest, "context");
    let chosen = get(latest, "pick");
    let before = get(&get(baseline, "pick"), "candidate");
    let after = get(&chosen, "candidate");
    let roads = |entry: &Value| get(&get(entry, "roadConditions"), "scoringApplied").is_truthy();
    let same_roads = roads(&before) == roads(&after);
    let same_adaptation = get(&adaptation(&before), "status") == get(&adaptation(&after), "status");
    let score = |c: &Value| comparable_score(c, same_roads, same_adaptation);
    let delta = js_sys::Math::round((score(&after)? - score(&before)?) * 1000.) / 1000.;
    let candidate = get(best, "candidate");
    let complete = get(&new, "coverageComplete").is_truthy();
    let original = get(&get(&old, "best"), "routeId") == get(&get(baseline, "pick"), "routeId");
    let changed = get(best, "routeId") != get(&chosen, "routeId");
    let recommendation = |different: bool| -> Value {
        if !different && !complete {
            Value::NULL
        } else {
            (!different).into()
        }
    };
    let lost = if original && !changed && !complete {
        Value::NULL
    } else {
        (original && changed).into()
    };
    let pick = obj! {
        "coverage"=>if complete{"complete"}else{"incomplete"},"originallyRecommendedRoute"=>original,
        "routeStillRecommended"=>recommendation(changed),
        "departureStillRecommended"=>recommendation(changed||get(&candidate,"departureAt")!=get(&after,"departureAt")),
        "lostOriginalBestPick"=>lost,
        "bestKnown"=>obj!{"routeId"=>get(best,"routeId"),"departureAt"=>get(&candidate,"departureAt"),
            "score"=>get(&candidate,"score"),"recommendationPriority"=>get(&candidate,"recommendationPriority")}
    };
    Ok(
        obj! {"scoreDeltaFromBaseline"=>delta,"significantScoreChange"=>delta.abs()>=5.,
        "standards"=>standards(&before,&after)?,"bestPick"=>pick,"contextChanges"=>changes(&old,&new)?},
    )
}
