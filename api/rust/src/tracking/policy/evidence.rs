use super::*;

fn certainty(triggered: bool, complete: bool) -> Value {
    if triggered || complete {
        triggered.into()
    } else {
        Value::NULL
    }
}

// Missing readings never establish that a hazard cleared. Ignore observations
// outside the ridden interval, including extended forecast samples.
#[wasm_bindgen(js_name=alertConditions)]
pub fn conditions(snapshot: &Value, threshold: f64) -> Result {
    let candidate = get(&get(snapshot, "pick"), "candidate");
    let start = get(&candidate, "departureAt");
    let end = get(&candidate, "finishAt");
    let hours = get(&candidate, "rideHours");
    let mut high = -1.;
    let mut rain_at = Value::NULL;
    let mut complete = true;
    if hours.is_truthy() {
        for hour in array(&hours)?.iter() {
            let from = get(&hour, "start");
            if from.ge(&end) || get(&hour, "end").le(&start) {
                continue;
            }
            match get(&get(&hour, "conditions"), "maximumPrecipitationProbability").as_f64() {
                Some(p) if p > high => {
                    high = p;
                    rain_at = if from.lt(&start) { start.clone() } else { from };
                }
                None => complete = false,
                _ => {}
            }
        }
    }
    let rain = if high < 0. {
        Value::NULL
    } else {
        obj! {"probability"=>high,"at"=>rain_at}
    };
    let input = original(&get(snapshot, "context"));
    let limit = get(
        &get(&get(&input, "preferences"), "temperature"),
        "comfortMinC",
    )
    .as_f64();
    let points = get(&get(&candidate, "temperatureAlongRide"), "points");
    let mut low = f64::INFINITY;
    let mut known = true;
    if get(&points, "length").is_truthy() {
        let duration = (time(&end) - time(&start)) / 60_000.;
        for point in array(&points)?.iter() {
            let minutes = number(&get(&point, "0"))?;
            if !(0.0..=duration).contains(&minutes) {
                continue;
            }
            let reading = coalesce(get(&point, "2"), get(&point, "1"));
            match reading.as_f64() {
                Some(v) => low = low.min(v),
                None => known = false,
            }
        }
    } else if let Some(v) = get(
        &get(&get(&candidate, "conditions"), "temperatureC"),
        "minimum",
    )
    .as_f64()
    {
        low = v;
    }
    let (cold, feels) = if let Some(limit) = limit.filter(|_| low.is_finite()) {
        (
            obj! {"minimumC"=>low,"limitC"=>limit},
            certainty(low < limit, known),
        )
    } else {
        (Value::NULL, Value::NULL)
    };
    Ok(
        obj! {"rain"=>rain,"rainLikely"=>certainty(high>=threshold,complete&&high>=0.),"cold"=>cold,"feelsCold"=>feels},
    )
}

#[wasm_bindgen(js_name=betterDeparture)]
pub fn better(pinned: &Value, best: &Value, at: &Value) -> bool {
    let departure = get(best, "departureAt");
    let status = get(&get(best, "standards"), "status");
    pinned.is_truthy()
        && best.is_truthy()
        && departure != get(pinned, "departureAt")
        && departure.gt(at)
        && (status == "meets" || status == "not_configured")
        && (get(best, "score").as_f64().unwrap_or_default()
            - get(pinned, "score").as_f64().unwrap_or_default()
            >= 5.
            || get(&get(pinned, "standards"), "status") == "below")
}

#[wasm_bindgen(js_name=qualifyingAlternative)]
pub fn alternative(snapshot: &Value, at: &Value) -> Result {
    let context = get(snapshot, "context");
    let pick = get(snapshot, "pick");
    let route = get(&pick, "routeId");
    let fresh = get(&get(&context, "weather"), "refreshAt");
    if !get(&context, "coverageComplete").is_truthy() || !fresh.is_truthy() || fresh.le(at) {
        return Ok(Value::NULL);
    }
    let options = get(&context, "routeBests");
    let best = if options.is_truthy() {
        array(&options)?
            .iter()
            .find(|r| get(r, "routeId") == route)
            .unwrap_or(Value::NULL)
    } else {
        get(&context, "best")
    };
    if get(&best, "routeId") == route
        && better(&get(&pick, "candidate"), &get(&best, "candidate"), at)
    {
        Ok(best)
    } else {
        Ok(Value::NULL)
    }
}

pub(crate) fn sources(weather: &Value) -> Result {
    let routes = get(weather, "routeSources");
    if !routes.is_truthy() {
        return Ok(Value::UNDEFINED);
    }
    let entries=array(&routes)?.iter().map(|route|obj!{
        "routeId"=>get(&route,"routeId"),"selectedSource"=>get(&route,"selectedSource"),"forecast"=>get(&route,"forecast")
    }).collect::<Array>();
    Ok(entries.into())
}

pub(super) struct Evidence {
    pub reference: Value,
    pub conditions: Value,
    pub option: Value,
}

pub(super) async fn evidence(host: &Value, snapshot: &Value, at: &Value) -> Result<Evidence> {
    let context = get(snapshot, "context");
    let weather = get(&context, "weather");
    // Field order is part of the durable digest. Preserve old references
    // across upgrades, including snapshots with no per-route sources.
    let identity = obj! {
        "inputs"=>get(&context,"inputs"),"pinnedInput"=>get(&context,"pinnedInput"),
        "routes"=>get(&context,"routes"),"history"=>get(&context,"history"),
        "algorithm"=>get(&context,"algorithmVersion"),"source"=>get(&weather,"selectedSource"),
        "routeSources"=>sources(&weather)?
    };
    let digest = task!(host, "trackingDigest", identity)?;
    let candidate = get(&get(snapshot, "pick"), "candidate");
    let standards = get(&candidate, "standards");
    let failures = array(&get(&standards, "failures"))?
        .iter()
        .map(|f| get(&f, "standard"))
        .collect::<Array>();
    failures.sort();
    let conditions = conditions(snapshot, number(&get(host, "rainThreshold"))?)?;
    let option = alternative(snapshot, at)?;
    let key = if option.is_truthy() {
        let route = string(&get(&option, "routeId"))?;
        let departure = string(&get(&get(&option, "candidate"), "departureAt"))?;
        format!("{route}/{departure}").into()
    } else {
        Value::NULL
    };
    let reference = obj! {
        "contextKey"=>digest,"score"=>get(&candidate,"score"),
        "adaptation"=>get(&get(&get(&candidate,"temperatureAssessment"),"adaptation"),"status"),
        "roadScoringApplied"=>get(&get(&candidate,"roadConditions"),"scoringApplied"),
        "failures"=>failures,"standardsKnown"=>get(&standards,"status")!="unknown",
        "rainLikely"=>get(&conditions,"rainLikely"),"feelsCold"=>get(&conditions,"feelsCold"),"alternative"=>key
    };
    Ok(Evidence {
        reference,
        conditions,
        option,
    })
}
