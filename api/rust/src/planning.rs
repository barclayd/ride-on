//! Request orchestration for road, ground and forecast comparisons. Keep the
//! large forecast/route objects in the host. Rust passes references to them.
use crate::{
    bridge::*,
    router::Operation::{self, *},
};
use js_sys::{Array, Date, Object};
use wasm_bindgen::JsCast;
mod recommendations;
mod scores;
mod windows;

fn missing(c: &Request) -> Value {
    c.error(404, "ROUTE_NOT_FOUND", "One or more routes were not found.")
}

async fn conditions(c: &Request, op: Operation) -> Result {
    let ground = matches!(op, PostGroundEvidence | PostGroundAssessment);
    let data = c
        .body(if matches!(op, PostGroundEvidence) {
            "ground"
        } else {
            "assessment"
        })
        .await?;
    let ids = array(&get(&data, "routeIds"))?;
    let routes = array(&task!(get(&c.host, "routes"), "getMany", &c.owner, &ids)?)?;
    if routes.length() != ids.length() {
        return Err(missing(c));
    }
    if ground && get(&c.env, "GROUND_EVIDENCE_MODE") != "non-commercial" {
        return Err(c.error(
            503,
            "GROUND_EVIDENCE_DISABLED",
            "Ground evidence is not enabled.",
        ));
    }
    if matches!(op, PostGroundEvidence) {
        return c.json(task!(c.host, "groundEvidence", &routes, c.now()?)?);
    }
    let mut speed = get(&data, "averageSpeedKph");
    if ground || !speed.is_truthy() {
        let user = task!(get(&c.host, "users"), "get", &c.owner)?;
        let settings = coalesce(get(&user, "settings"), get(&c.host, "defaultSettings"));
        speed = coalesce(speed, get(&get(&settings, "riding"), "averageSpeedKph"));
    }
    let at = c.now()?;
    let start = number(&call!(at, "getTime")?)?;
    let time = get(&data, "departureAt");
    let departure = Date::parse(&string(&time)?);
    if ground {
        let error = call!(
            c.host,
            "assessmentWindowError",
            &routes,
            departure,
            &speed,
            start
        )?;
        if error.is_truthy() {
            return Err(c.error(400, "BAD_REQUEST", &string(&error)?));
        }
        let evidence = task!(c.host, "groundEvidence", &routes, &at)?;
        return c.json(call!(
            c.host,
            "assessGround",
            &routes,
            evidence,
            departure,
            speed,
            start
        )?);
    }
    const HOUR: f64 = 3_600_000.;
    let metres = number(&speed)? * 1000.;
    let mut end = departure;
    for route in routes.iter() {
        end = end.max(departure + number(&get(&route, "distanceM"))? / metres * HOUR);
    }
    if departure < start || end > ((start / HOUR).floor() + 240.) * HOUR {
        return Err(c.error(
            400,
            "BAD_REQUEST",
            "Choose a future ride finishing within the ten-day forecast window.",
        ));
    }
    let mut sections = 0.;
    let limit = number(&get(&c.host, "maxSections"))?;
    for route in routes.iter() {
        sections += number(&call!(c.host, "ridingCount", route)?)?;
        if sections > limit {
            return Err(c.error(
                400,
                "BAD_REQUEST",
                "This assessment exceeds 12000 sections. Request fewer routes.",
            ));
        }
    }
    let roads = task!(c.host, "roads", &routes, &speed, start, end)?;
    let details = Array::new();
    for route in routes.iter() {
        let id = get(&route, "id");
        let info = call!(roads, "details", &id, &time)?;
        details.push(&extend(
            &obj! {"routeId"=>id,"sourceHash"=>get(&route,"sourceHash")},
            &info,
        ));
    }
    c.json(obj!{"issuedAt"=>call!(at,"toISOString")?,"departureAt"=>time,"averageSpeedKph"=>speed,"routes"=>details})
}

pub async fn handle(c: &Request, op: Operation) -> Result {
    match op {
        GetWeatherProviders => {
            let weather = get(&get(&c.host, "defaultSettings"), "weather");
            return c.json(obj!{"defaultProviderId"=>call!(c.host,"weatherProviderIdForPolicy",&weather)?,
                "defaultPolicy"=>weather,"providers"=>call!(c.host,"describeWeatherProviders",&c.env)?});
        }
        PostGroundEvidence | PostGroundAssessment | PostRecommendationsRoadConditions => {
            return conditions(c, op).await
        }
        _ => {}
    }
    let windows = matches!(op, PostRecommendationsNextWindows);
    let raw = c
        .body(if windows {
            "nextWindows"
        } else {
            "recommendation"
        })
        .await?;
    let at = if windows { Value::UNDEFINED } else { c.now()? };
    let ids = array(&get(&raw, "routeIds"))?;
    let store = get(&c.host, "routes");
    let mut queries = Vec::with_capacity(3);
    queries.push(call!(get(&c.host, "users"), "get", &c.owner)?);
    if get(&store, "getRecords").is_function() {
        queries.push(call!(store, "getRecords", &c.owner, &ids)?)
    } else {
        // Custom stores may only support single-record reads.
        let reads = ids
            .iter()
            .map(|id| call!(store, "get", &c.owner, id))
            .collect::<Result<Array>>()?;
        queries.push(js_sys::Promise::all(&reads).into());
    }
    if !windows && !get(&raw, "displayOnly").is_truthy() {
        queries.push(call!(
            c.host,
            "activeTracking",
            &c.db,
            &c.owner,
            call!(at, "toISOString")?
        )?)
    }
    let loaded = all(&queries).await?;
    let user = loaded.get(0);
    let saved = if user.is_truthy() {
        obj! {"id"=>get(&user,"id"),"version"=>get(&user,"version")}
    } else {
        Value::NULL
    };
    let records = Array::new();
    let routes = Array::new();
    for record in array(&loaded.get(1))?.iter() {
        if record.is_truthy() {
            routes.push(&get(&record, "route"));
            records.push(&record);
        }
    }
    let patch = if windows {
        raw.clone()
    } else {
        let riding = extend(&obj! {}, &coalesce(get(&raw, "riding"), obj! {}));
        js_sys::Reflect::delete_property(riding.unchecked_ref::<Object>(), &"window".into())?;
        extend(&raw, &obj! {"riding"=>riding})
    };
    let settings = call!(c.host, "settings", patch, get(&user, "settings"))?;
    let response = if windows {
        windows::suggest(c, raw, settings, routes, records).await?
    } else {
        let plan = loaded.get(2);
        let tracked = if ids.includes(&get(&plan, "route_id"), 0) {
            plan
        } else {
            Value::NULL
        };
        recommendations::Comparison {
            c,
            raw,
            at,
            records,
            routes,
            settings,
            tracked,
        }
        .execute()
        .await?
    };
    set(&response, "savedUser", saved);
    c.json(response)
}
