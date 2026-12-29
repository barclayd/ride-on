//! Common implementation for the scoped API-key and MCP transports.
use crate::bridge::*;
use js_sys::Array;
use wasm_bindgen::prelude::*;

async fn profile(c: &Request) -> Result {
    let user = task!(get(&c.host, "users"), "get", &c.owner)?;
    if !user.is_truthy() {
        return Err(c.error(
            404,
            "USER_NOT_FOUND",
            "Finish setting up your rider profile in Ride On before scoring routes.",
        ));
    }
    Ok(user)
}
async fn read_file(c: &Request, input: &Value) -> Result {
    task!(
        c.host,
        "importRouteFile",
        get(input, "file"),
        get(input, "name"),
        c.iso()?
    )
}

#[wasm_bindgen(js_name=runAgent)]
pub async fn run(host: Value, owner: Value, operation: String, input: Value) -> Result {
    let mut c = Request::new(host);
    c.owner = owner;
    let store = get(&c.host, "store");
    match operation.as_str() {
        "get_preferences" => {
            let user = profile(&c).await?;
            let settings = get(&user, "settings");
            Ok(
                obj! {"displayName"=>get(&user,"displayName"),"version"=>get(&user,"version"),
                "updatedAt"=>get(&user,"updatedAt"),"settings"=>&settings,
                "preferenceLevels"=>call!(c.host,"preferenceLevels",get(&settings,"preferences"))?},
            )
        }
        "list_routes" => task!(store, "list", &c.owner, input),
        "get_route_file" => {
            let row = task!(store, "get", &c.owner, get(&input, "routeId"))?;
            if !row.is_truthy() {
                return Err(c.error(
                    404,
                    "ROUTE_NOT_FOUND",
                    "The route was not found in your library.",
                ));
            }
            Ok(obj! {"route"=>call!(c.host,"storedRouteSummary",&row)?,
            "file"=>obj!{"format"=>"gpx","content"=>call!(c.host,"routeGpx",get(&row,"route"))?}})
        }
        "add_route" => {
            profile(&c).await?;
            let route = read_file(&c, &input).await?;
            // Share the source key across transports for idempotent imports.
            let key = task!(
                c.host,
                "fingerprint",
                obj! {"sourceHash"=>get(&route,"sourceHash"),"name"=>get(&route,"name")}
            )?;
            let source = obj! {"providerId"=>"mcp","externalId"=>key};
            let mut row = task!(store, "findSource", &c.owner, &source)?;
            let mut outcome = "unchanged";
            if !row.is_truthy() {
                row = obj! {"route"=>&route,"source"=>&source,"version"=>1,"updatedAt"=>get(&route,"createdAt")};
                if task!(store, "createImported", &c.owner, &row)?.is_truthy() {
                    outcome = "created";
                } else {
                    row = task!(store, "findSource", &c.owner, &source)?;
                    if !row.is_truthy() {
                        return Err("Route import was not persisted.".into());
                    }
                }
            }
            Ok(obj! {"outcome"=>outcome,"route"=>call!(c.host,"storedRouteSummary",row)?})
        }
        "score_routes" => {
            let ids = array(&get(&input, "routeIds"))?;
            let routes = array(&task!(store, "getMany", &c.owner, &ids)?)?;
            if routes.length() != ids.length() {
                return Err(c.error(
                    404,
                    "ROUTE_NOT_FOUND",
                    "One or more routes were not found in your library.",
                ));
            }
            score(&c, input, routes, true).await
        }
        "score_route_file" => {
            let route = read_file(&c, &input).await?;
            score(&c, input, Array::of1(&route), false).await
        }
        _ => Err(c.error(404, "OPERATION_NOT_FOUND", "Unknown agent operation.")),
    }
}

async fn score(c: &Request, request: Value, routes: Array, saved: bool) -> Result {
    let user = profile(c).await?;
    let settings = get(&user, "settings");
    let now = c.now()?;
    let date = get(&request, "date");
    let ahead = number(&call!(
        c.host,
        "daysAhead",
        &now,
        get(&settings, "timeZone"),
        &date
    )?)?;
    if !(0.0..=14.0).contains(&ahead) {
        return Err(c.error(
            400,
            "INVALID_RIDE_DATE",
            "Choose today or a date within the next 14 days. Forecast coverage may be shorter.",
        ));
    }
    let window = coalesce(
        get(&request, "window"),
        get(&get(&settings, "planning"), "window"),
    );
    let ids: Array = routes.iter().map(|r| get(&r, "id")).collect();
    let input = call!(
        c.host,
        "resolveInput",
        obj! {"routeIds"=>ids,"date"=>date,"riding"=>obj!{"window"=>window}},
        &settings
    )?;
    let replay = get(&request, "includeReplay");
    let context = call!(c.host, "context", &now, &replay)?;
    let comparison = task!(
        c.host,
        "evaluateComparisons",
        &routes,
        Array::of1(&input),
        &input,
        context
    )?;
    let result = get(&array(&get(&comparison, "comparisons"))?.get(0), "result");
    if !result.is_truthy() {
        return Err("Assessment missing.".into());
    }
    let facts:Array=routes.iter().map(|r|obj!{"id"=>get(&r,"id"),"sourceHash"=>get(&r,"sourceHash"),"name"=>get(&r,"name"),
        "distanceM"=>get(&r,"distanceM"),"ascentM"=>get(&r,"ascentM"),"warnings"=>get(&r,"warnings")}).collect();
    let evidence = obj! {"algorithmVersion"=>get(&c.host,"algorithm"),"revision"=>get(&c.host,"revision"),
    "evaluatedAt"=>call!(now,"toISOString")?,"preferenceVersion"=>get(&user,"version"),"preferenceUpdatedAt"=>get(&user,"updatedAt"),
    "settings"=>settings,"resolvedInput"=>&input,"routes"=>facts,"weather"=>get(&comparison,"weather"),"history"=>get(&comparison,"history")};
    if replay.is_truthy() {
        set(&evidence, "replay", get(&comparison, "replay"));
    }
    let project = |field| -> Result<Array> {
        let step = get(&get(&input, "riding"), "departureStepMinutes");
        array(&get(&result, field))?
            .iter()
            .map(|route| call!(c.host, "presentRoute", route, &step))
            .collect()
    };
    Ok(
        obj! {"saved"=>saved,"scoreRange"=>obj!{"minimum"=>0,"maximum"=>100},"recommendation"=>get(&result,"recommendedRouteId"),
        "rankings"=>project("rankings")?,"unranked"=>project("unranked")?,"evidence"=>&evidence,
        "evidenceSha256"=>task!(c.host,"fingerprint",&evidence)?,"limitations"=>get(&c.host,"limitations")},
    )
}
