//! Evaluate each (local day, window) once across the three follow-up searches.
use super::*;
use js_sys::{Map, JSON};

fn key(date: &Value, window: &Value) -> Result {
    Ok(JSON::stringify(&Array::of2(date, window))?.into())
}

pub(super) async fn suggest(
    c: &Request,
    raw: Value,
    settings: Value,
    routes: Array,
    records: Array,
) -> Result {
    let host = &c.host;
    let at = c.now()?;
    let zone = get(&settings, "timeZone");
    let searches = array(&call!(
        host,
        "nextWindowSearches",
        get(&raw, "after"),
        &zone,
        &at
    )?)?;
    let ids = array(&get(&raw, "routeIds"))?;
    if routes.length() != ids.length() {
        return Err(missing(c));
    }
    let seen = js_sys::Set::new(&Value::UNDEFINED);
    let inputs = Array::new();
    for search in searches.iter() {
        let window = get(&search, "window");
        for date in array(&get(&search, "dates"))?.iter() {
            let key = key(&date, &window)?;
            if seen.has(&key) {
                continue;
            }
            seen.add(&key);
            let riding = extend(&get(&settings, "riding"), &obj! {"window"=>&window});
            let resolved = call!(
                host,
                "recommendationWithSettings",
                obj! {"routeIds"=>&ids,"date"=>date,"riding"=>riding},
                &settings
            )?;
            // Skipped/repeated local times may make a generated window invalid.
            let parsed = call!(host, "tryWindow", resolved)?;
            if get(&parsed, "success").is_truthy() {
                inputs.push(&get(&parsed, "data"));
            }
        }
    }
    if inputs.length() == 0 {
        return Err("The daylight search must supply a valid comparison.".into());
    }
    let context = call!(host, "comparisonContext", &at)?;
    let shared = task!(
        host,
        "evaluateComparisons",
        &routes,
        &inputs,
        inputs.get(0),
        context
    )?;
    let index = Map::new();
    for item in array(&get(&shared, "comparisons"))?.iter() {
        let input = get(&item, "input");
        index.set(
            &key(&get(&input, "date"), &get(&get(&input, "riding"), "window"))?,
            &item,
        );
    }
    let preferences = get(&settings, "preferences");
    let minimum =
        Object::keys(get(&preferences, "minimumStandards").unchecked_ref::<Object>()).length() > 0;
    let windows = Array::new();
    let omitted = Array::new();
    let generated = call!(at, "toISOString")?;
    let step = get(&get(&settings, "riding"), "departureStepMinutes");
    let mut winner = Value::NULL;
    for search in searches.iter() {
        let window = get(&search, "window");
        let dates = array(&get(&search, "dates"))?;
        let kind = get(&search, "kind");
        let days = Array::new();
        let selected = Array::new();
        let results = Array::new();
        for date in dates.iter() {
            let item = index.get(&key(&date, &window)?);
            if item.is_truthy() {
                selected.push(&get(&item, "input"));
                results.push(&get(&item, "result"));
                days.push(&get(&item, "summary"));
            } else {
                days.push(&obj!{"date"=>date,"availability"=>"none","availabilityReason"=>"invalid_window_time"});
            }
        }
        let evaluation = call!(host, "mergeDays", results, minimum)?;
        let route = array(&get(&evaluation, "rankings"))?.get(0);
        let best = get(&route, "best");
        let details =
            obj! {"kind"=>&kind,"searchRange"=>recommendations::range(&dates),"days"=>days};
        let id = get(&route, "routeId");
        let unranked = Array::new();
        if !best.is_truthy() {
            for item in array(&get(&evaluation, "unranked"))?.iter() {
                unranked.push(&obj!{"routeId"=>get(&item,"routeId"),"verdict"=>call!(host,"verdictFor",&item)?});
            }
            omitted.push(&extend(
                &details,
                &obj! {"reasonCode"=>"no_ranked_ride","unranked"=>unranked},
            ));
            continue;
        }
        if kind == "best_next_days"
            && windows.iter().any(|w| {
                let candidate = get(&w, "best");
                get(&candidate, "routeId") == id
                    && get(&candidate, "departureAt") == get(&best, "departureAt")
            })
        {
            omitted.push(&extend(
                &details,
                &obj! {"reasonCode"=>"duplicate","unranked"=>unranked},
            ));
            continue;
        }
        let tracking = call!(
            host,
            "contextFor",
            &shared,
            selected,
            &records,
            &generated,
            &evaluation
        )?;
        let picks = Array::of1(&obj! {"routeId"=>&id,"candidate"=>&best});
        let refs = task!(host, "issueReferences", &c.db, &c.owner, tracking, picks)?;
        let choice = extend(
            &obj! {"routeId"=>&id,"routeName"=>get(&route,"routeName")},
            &call!(host, "withReference", &best, &id, refs)?,
        );
        let status = get(&get(&best, "standards"), "status");
        let suggestion = extend(
            &details,
            &obj! {
            "date"=>get(&best,"date"),"window"=>window,"effectiveWindow"=>get(&route,"effectiveWindow"),
            "minimumStandardsStatus"=>get(&evaluation,"minimumStandardsStatus"),
            "recommendationKind"=>if status=="meets"||status=="not_configured"{"best_pick"}else{"best_available"},
            "message"=>get(&evaluation,"message"),"verdict"=>call!(host,"verdictFor",&route)?,
            "coverage"=>get(&call!(host,"presentRoute",&route,&step)?,"coverage"),
            "warnings"=>get(&route,"warnings"),"best"=>&choice},
        );
        if !winner.is_truthy()
            || number(&call!(
                host,
                "compareWindows",
                choice,
                get(&winner, "best")
            )?)? < 0.
        {
            winner = suggestion.clone();
        }
        windows.push(&suggestion);
    }
    Ok(
        obj! {"algorithmVersion"=>get(host,"algorithm"),"generatedAt"=>generated,"timeZone"=>zone,"windows"=>windows,
        "omitted"=>omitted,"recommendedKind"=>null(get(&winner,"kind")),"resolvedPreferences"=>&preferences,
        "preferenceLevels"=>call!(host,"preferenceLevels",preferences)?,"riding"=>get(&settings,"riding"),
        "forecast"=>get(&shared,"forecast"),"history"=>get(&shared,"history"),"weather"=>get(&shared,"weather")},
    )
}
