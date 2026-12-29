use crate::{
    bridge::*,
    router::Operation::{self, *},
};
use js_sys::{Array, JSON};

fn missing(c: &Request) -> Value {
    c.error(404, "ROUTE_NOT_FOUND", "The route was not found.")
}
fn conflict(c: &Request) -> Value {
    c.error(
        409,
        "USER_VERSION_CONFLICT",
        "Your profile has changed. Read GET /users/me and retry with its version.",
    )
}
async fn user(c: &Request) -> Result {
    let value = task!(get(&c.host, "users"), "get", &c.owner)?;
    if !value.is_truthy() {
        return Err(c.error(
            404,
            "USER_NOT_FOUND",
            "Create your user profile with POST /users.",
        ));
    }
    Ok(value)
}
async fn profile(c: &Request, data: Value) -> Result {
    let settings = get(&data, "settings");
    let pause = task!(
        c.host,
        "readPause",
        &c.db,
        &c.owner,
        get(&settings, "timeZone")
    )?;
    let fields = obj! {
        "pause"=>call!(c.host,"activePause",pause,c.now()?)?,
        "weatherProviderId"=>call!(c.host,"weatherProviderIdForPolicy",get(&settings,"weather"))?,
        "preferenceLevels"=>call!(c.host,"preferenceLevels",get(&settings,"preferences"))?
    };
    Ok(obj! {"user"=>extend(&data,&fields)})
}

async fn users(c: &Request, op: Operation) -> Result {
    let store = get(&c.host, "users");
    match op {
        PostUsers => {
            let input = c.body("createUser").await?;
            let at = c.iso()?;
            let data = obj! {"schemaVersion"=>1,"id"=>&c.owner,"version"=>1,"displayName"=>get(&input,"displayName"),
            "createdAt"=>&at,"updatedAt"=>&at,"settings"=>call!(c.host,"settings",get(&input,"settings"))?};
            if !task!(store, "create", &data)?.is_truthy() {
                return Err(c.error(
                    409,
                    "USER_ALREADY_EXISTS",
                    "Your user profile already exists. Use PATCH /users/me to update it.",
                ));
            }
            c.set_header("Location", "/users/me")?;
            c.respond(profile(c, data).await?, 201)
        }
        PatchUsersMe => {
            let input = c.body("updateUser").await?;
            let current = user(c).await?;
            let version = get(&input, "expectedVersion");
            if get(&current, "version") != version {
                return Err(conflict(c));
            }
            let data = extend(
                &current,
                &obj! {
                    "version"=>number(&version)?+1.,
                    "updatedAt"=>c.iso()?,
                    "displayName"=>coalesce(get(&input,"displayName"),get(&current,"displayName")),
                    "settings"=>call!(c.host,"settings",get(&input,"settings"),get(&current,"settings"))?
                },
            );
            if !task!(store, "update", &data, version)?.is_truthy() {
                return Err(conflict(c));
            }
            c.json(profile(c, data).await?)
        }
        _ => {
            if op == PutUsersMePause {
                let input = c.body("pause").await?;
                crate::users::put_pause(c, user(c).await?, get(&input, "until")).await?;
            } else if op == DeleteUsersMePause {
                user(c).await?;
                crate::users::delete_pause(c).await?;
            }
            c.json(profile(c, user(c).await?).await?)
        }
    }
}

async fn selection(c: &Request, op: Operation) -> Result {
    let store = get(&c.host, "selections");
    let data = if op == GetRouteSelection {
        task!(store, "get", &c.owner)?
    } else {
        let input = c.body("selection").await?;
        let expected = number(&get(&input, "expectedVersion"))?;
        let ids = get(&input, "routeIds");
        let data = obj! {"routeIds"=>&ids,"version"=>expected+1.,"updatedAt"=>c.iso()?};
        if !task!(store, "update", &c.owner, &data, expected)?.is_truthy() {
            let routes = task!(get(&c.host, "routes"), "getMany", &c.owner, &ids)?;
            if get(&routes, "length") != get(&ids, "length") {
                return Err(c.error(404, "ROUTE_NOT_FOUND", "One or more routes were not found."));
            }
            return Err(c.error(409,"SELECTION_VERSION_CONFLICT","Your selection has changed. Read GET /route-selection and reconcile before retrying."));
        }
        data
    };
    c.json(obj! {"selection"=>data})
}

async fn plans(c: &Request, op: Operation) -> Result {
    let owner = &c.owner;
    let id = if op == GetRoutePlans {
        Value::UNDEFINED
    } else {
        c.id()?
    };
    if op == DeleteRoutePlansRouteId {
        c.run(
            "DELETE FROM route_plans WHERE owner_id = ? AND route_id = ?",
            &[owner.clone(), id],
        )
        .await?;
        return c.empty(204);
    }
    let input = if op == PutRoutePlansRouteId {
        c.body("routePlan").await?
    } else {
        Value::UNDEFINED
    };
    let at = c.now()?;
    let settings = get(&task!(get(&c.host, "users"), "get", owner)?, "settings");
    let zone = get(&settings, "timeZone");
    let today = call!(c.host, "date", &at, &zone)?;
    if op == GetRoutePlans {
        let rows=c.rows("SELECT route_id,date,window_json,updated_at FROM route_plans WHERE owner_id=? AND date>=? ORDER BY date,route_id",&[owner.clone(),today]).await?;
        let plans = Array::new();
        for row in rows.iter() {
            let window = match get(&row, "window_json").as_string() {
                Some(text) => JSON::parse(&text)?,
                None => Value::NULL,
            };
            plans.push(&c.validate("storedPlan",&obj!{"routeId"=>get(&row,"route_id"),"date"=>get(&row,"date"),"window"=>window,"updatedAt"=>get(&row,"updated_at")})?);
        }
        return c.json(obj! {"plans"=>plans});
    }
    if !c
        .first(
            "SELECT 1 FROM routes WHERE owner_id=? AND id=?",
            &[owner.clone(), id.clone()],
        )
        .await?
        .is_truthy()
    {
        return Err(missing(c));
    }
    let date = get(&input, "date");
    let mut valid = date == today;
    for offset in 1..=6 {
        if valid {
            break;
        }
        valid = date == call!(c.host, "date", &at, &zone, offset)?;
    }
    if !valid {
        return Err(c.error(
            422,
            "PLAN_DATE_OUT_OF_RANGE",
            "Choose today or one of the next six days in your profile time zone.",
        ));
    }
    let updated = call!(at, "toISOString")?;
    let window = get(&input, "window");
    let encoded = if window.is_null() {
        Value::NULL
    } else {
        JSON::stringify(&window)?.into()
    };
    // Keep the shortlist check and upsert in a single D1 statement.
    let saved = c
        .first(
            "INSERT INTO route_plans(owner_id,route_id,date,window_json,updated_at)
        SELECT ?1,?2,?3,?4,?5 WHERE EXISTS (
          SELECT 1 FROM route_selections s,json_each(s.selection_json,'$.routeIds') r
          WHERE s.owner_id=?1 AND r.value=?2)
        ON CONFLICT(owner_id,route_id) DO UPDATE SET date=excluded.date,
        window_json=excluded.window_json,updated_at=excluded.updated_at RETURNING route_id",
            &[
                owner.clone(),
                id.clone(),
                date.clone(),
                encoded,
                updated.clone(),
            ],
        )
        .await?;
    if !saved.is_truthy() {
        return Err(c.error(
            422,
            "ROUTE_NOT_SHORTLISTED",
            "Add the route to your shortlist before planning it.",
        ));
    }
    c.json(obj! {"plan"=>obj!{"routeId"=>id,"date"=>date,"window"=>window,"updatedAt"=>updated}})
}

async fn upload(c: &Request) -> Result {
    let kind = c.header("Content-Type")?.as_string().unwrap_or_default();
    let (bytes, name) = if kind.starts_with("multipart/form-data") {
        let bytes = task!(c.host, "bytes", 5_100_000)?;
        let form = task!(c.host, "multipart", bytes, kind)
            .map_err(|_| c.error(400, "BAD_MULTIPART", "Upload a GPX file in the file field."))?;
        let files = call!(form, "getAll", "file")?;
        let file = call!(form, "get", "file")?;
        if !file.is_truthy() || file.is_string() || get(&files, "length") != 1 {
            return Err(c.error(
                400,
                "MISSING_FILE",
                "Supply exactly one GPX file in the file field.",
            ));
        }
        let name = call!(form, "get", "name")?;
        (
            task!(file, "arrayBuffer")?,
            if name.is_string() {
                name
            } else {
                Value::UNDEFINED
            },
        )
    } else if matches!(
        kind.split(';').next().unwrap_or_default().trim(),
        "application/gpx+xml" | "application/xml" | "text/xml"
    ) {
        (task!(c.host, "bytes", 5_000_000)?, Value::UNDEFINED)
    } else {
        return Err(c.error(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "Use application/gpx+xml or multipart/form-data with a file field.",
        ));
    };
    let xml = call!(c.host, "decode", bytes)
        .map_err(|_| c.error(422, "INVALID_GPX", "GPX must be UTF-8 encoded."))?;
    let route = task!(c.host, "importGpx", xml, name, c.iso()?)?;
    task!(get(&c.host, "routes"), "save", &c.owner, &route)?;
    c.set_header(
        "Location",
        format!("/routes/{}", string(&get(&route, "id"))?),
    )?;
    let record = obj! {"route"=>&route,"version"=>1,"updatedAt"=>get(&route,"createdAt"),"source"=>Value::NULL};
    c.respond(
        obj! {"route"=>call!(c.host,"storedRouteSummary",record)?},
        201,
    )
}
async fn enrich(c: &Request, id: Value) -> Result {
    let body = c.read("geometry", 6_000_000).await?;
    let store = get(&c.host, "routes");
    let current = task!(store, "get", &c.owner, id)?;
    if !current.is_truthy() {
        return Err(missing(c));
    }
    let expected = get(&body, "expectedVersion");
    if get(&current, "version") != expected {
        return Err(c.error(
            409,
            "ROUTE_VERSION_CONFLICT",
            "Read the current route version before enriching geometry.",
        ));
    }
    let parsed = task!(c.host, "importGpx", get(&body, "gpx"))?;
    let route = get(&current, "route");
    if get(&route, "sourceHash") != get(&parsed, "sourceHash") {
        return Err(c.error(
            409,
            "ROUTE_CONTENT_MISMATCH",
            "Upload the exact original GPX for this route version.",
        ));
    }
    let geometry = get(&parsed, "geometry");
    if !geometry.is_truthy() {
        return Err(c.error(
            422,
            "GEOMETRY_UNAVAILABLE",
            "This GPX is too sparse or large for overlap assessment.",
        ));
    }
    if get(&route, "geometry").is_truthy() {
        return c.json(
            obj! {"outcome"=>"unchanged","route"=>call!(c.host,"storedRouteSummary",current)?},
        );
    }
    let data = extend(
        &current,
        &obj! {"route"=>extend(&route,&obj!{"geometry"=>geometry}),"version"=>number(&expected)?+1.,"updatedAt"=>c.iso()?},
    );
    if !task!(store, "replaceImported", &c.owner, &data, expected)?.is_truthy() {
        return Err(c.error(
            409,
            "ROUTE_VERSION_CONFLICT",
            "The route changed during enrichment.",
        ));
    }
    c.json(obj! {"outcome"=>"updated","route"=>call!(c.host,"storedRouteSummary",data)?})
}

pub async fn handle(c: &Request, op: Operation) -> Result {
    let store = get(&c.host, "routes");
    let owner = &c.owner;
    match op {
        GetUsersMe | PostUsers | PatchUsersMe | DeleteUsersMePause | PutUsersMePause => {
            return users(c, op).await
        }
        GetRouteSelection | PutRouteSelection => return selection(c, op).await,
        GetRoutePlans | PutRoutePlansRouteId | DeleteRoutePlansRouteId => {
            return plans(c, op).await
        }
        GetRouteSources => return c.json(obj! {"sources"=>call!(c.host,"descriptors")?}),
        PostRouteImports => {
            let input = c.read("sourceImport", 6_000_000).await?;
            let provider = call!(
                get(&c.host, "sources"),
                "get",
                get(&get(&input, "source"), "providerId")
            )?;
            if !provider.is_truthy() {
                return Err(c.error(
                    422,
                    "UNSUPPORTED_ROUTE_SOURCE",
                    "Use a provider from GET /route-sources.",
                ));
            }
            let request = extend(&input, &obj! {"ownerId"=>owner,"importedAt"=>c.iso()?});
            let result = task!(c.host, "importSourceRoute", request, provider, store)?;
            let record = get(&result, "record");
            let outcome = get(&result, "outcome");
            c.set_header(
                "Location",
                format!("/routes/{}", string(&get(&get(&record, "route"), "id"))?),
            )?;
            return c.respond(
                obj! {"outcome"=>&outcome,"route"=>call!(c.host,"storedRouteSummary",record)?},
                if outcome == "created" { 201 } else { 200 },
            );
        }
        PostRoutes => return upload(c).await,
        GetRoutes => {
            let query = c.query("library")?;
            let cursor = get(&query, "cursor");
            if cursor.is_truthy() && !task!(store, "get", owner, cursor)?.is_truthy() {
                return Err(c.error(
                    400,
                    "INVALID_CURSOR",
                    "Use a nextCursor from your route library.",
                ));
            }
            let data = task!(store, "list", owner, &query)?;
            set(&data, "limit", get(&query, "limit"));
            return c.json(data);
        }
        _ => {}
    }
    let id = c.id()?;
    if op == DeleteRoutesId {
        if !task!(store, "delete", owner, id, c.iso()?)?.is_truthy() {
            return Err(missing(c));
        }
        return c.empty(204);
    }
    if op == PutRoutesIdGeometry {
        return enrich(c, id).await;
    }
    let record = task!(store, "get", owner, &id)?;
    if !record.is_truthy() {
        return Err(missing(c));
    }
    let route = get(&record, "route");
    let version = get(&record, "version");
    let geometry = null(get(&route, "geometry"));
    match op {
        GetRoutesId => c.json(obj! {"route"=>call!(c.host,"storedRouteSummary",record)?}),
        GetRoutesIdGeometry => c.json(obj! {"routeId"=>id,"version"=>version,"geometry"=>geometry}),
        GetRoutesIdSurface => {
            let surface = get(&route, "surface");
            let live = if get(&surface, "sourceHash") == get(&route, "sourceHash") {
                surface
            } else {
                Value::NULL
            };
            c.json(obj!{"routeId"=>id,"version"=>version,"surface"=>live,"summary"=>call!(c.host,"surfaceSummary",route)?})
        }
        GetRoutesIdElevation => {
            if get(&c.env, "ELEVATION_MODE") != "non-commercial" {
                return Err(c.error(503, "ELEVATION_DISABLED", "Route elevation is not enabled."));
            }
            let profile = if geometry.is_truthy() {
                let heights = task!(c.host, "elevation", geometry).map_err(|_| {
                    c.error(
                        503,
                        "ELEVATION_UNAVAILABLE",
                        "Route elevation is unavailable right now.",
                    )
                })?;
                if heights.is_truthy() {
                    obj! {"heightsM"=>heights,"attribution"=>get(&c.host,"attribution")}
                } else {
                    Value::NULL
                }
            } else {
                Value::NULL
            };
            c.json(obj! {"routeId"=>id,"version"=>version,"elevation"=>profile})
        }
        GetRoutesIdGpx => {
            let body = call!(c.host, "routeGpx", &route)?;
            c.set_header("Content-Type", "application/gpx+xml; charset=utf-8")?;
            c.set_header(
                "Content-Disposition",
                call!(c.host, "gpxDisposition", get(&route, "name"))?,
            )?;
            call!(c.host, "body", body, 200)
        }
        _ => Err(c.missing()),
    }
}
