//! Manual ride logging. Route snapshots, idempotency, tombstones and version
//! checks share one D1 transaction per mutation.
use crate::{
    bridge::*,
    router::Operation::{self, *},
};
use js_sys::{Array, JSON};
mod experience;
mod learning;

const REVISION: &str = "SELECT revision FROM ride_history_revisions WHERE owner_id = ?";
// Omit the weather route. It can dwarf the rest of a page and is only needed
// by the background enrichment job.
const SELECT: &str = "SELECT r.id, r.route_id, r.source_hash, r.route_snapshot, r.ridden_on,
    r.time_zone, r.recorded_at, r.updated_at, r.version, r.request_hash, r.plan_json,
    r.experience_json, r.experience_version, r.recommendation_id,
    EXISTS(SELECT 1 FROM ride_geometries g WHERE g.owner_id=r.owner_id AND g.source_hash=r.source_hash) AS geometry_available,
    w.status AS weather_status, w.reason AS weather_reason
    FROM rides r LEFT JOIN ride_weather w ON w.owner_id=r.owner_id AND w.ride_id=r.id
    WHERE r.owner_id=?";

fn missing(c: &Request) -> Value {
    c.error(404, "RIDE_NOT_FOUND", "The ride was not found.")
}

fn date_checked(c: &Request, input: &Value) -> Result {
    let now = c.now()?;
    // rideDate is a strict ISO date, already validated against Temporal.
    let today = call!(c.host, "date", &now, get(input, "timeZone"))?;
    if string(&get(input, "riddenOn"))? > string(&today)? {
        return Err(c.error(400, "FUTURE_RIDE", "Choose today or a past date."));
    }
    call!(now, "toISOString")
}

fn rows(batch: &Value, index: u32) -> Result<Array> {
    array(&get(&array(batch)?.get(index), "results"))
}

async fn get_ride(c: &Request, id: &Value) -> Result {
    c.first(
        &format!("{SELECT} AND r.id=?"),
        &[c.owner.clone(), id.clone()],
    )
    .await
}

async fn create(c: &Request) -> Result {
    let header = c.header("Idempotency-Key")?;
    let key = c.validate("uuid", &coalesce(header, Value::UNDEFINED))?;
    let input = c.read("createRide", 400_000).await?;
    let timestamp = date_checked(c, &input)?;
    let id = call!(c.host, "rideUUID")?;
    let date = get(&input, "riddenOn");
    let route = get(&input, "routeId");
    let version = get(&input, "expectedRouteVersion");
    let zone = get(&input, "timeZone");
    let recommendation = get(&input, "recommendationId");
    let plan = get(&input, "plan");
    // Key order is part of the deployed SHA-256 fingerprint. Pre-plan
    // clients omitted plan and must replay identically to an explicit null.
    let fingerprint = obj! {"routeId"=>&route,"expectedRouteVersion"=>&version,
    "riddenOn"=>&date,"timeZone"=>&zone,"recommendationId"=>&recommendation};
    let plan_json = if plan.is_null() {
        Value::NULL
    } else {
        set(&fingerprint, "plan", &plan);
        JSON::stringify(&plan)?.into()
    };
    let hash = task!(c.host, "rideHash", JSON::stringify(&fingerprint)?)?;
    let owner = &c.owner;
    // INSERT ... SELECT captures the checked route version, even if a source
    // refresh races the request. Only attach a matching snapshot and date.
    let insert=c.statement("INSERT INTO rides
      (owner_id, id, idempotency_key, request_hash, route_id, source_hash,
       route_snapshot, ridden_on, time_zone, recorded_at, updated_at, plan_json, weather_route_json, recommendation_id)
      SELECT owner_id, ?1, ?2, ?3, id, json_extract(route_json, '$.sourceHash'),
       json_object('id', id, 'name', name, 'version', version,
        'distanceM', json_extract(route_json, '$.distanceM'), 'ascentM', json_extract(route_json, '$.ascentM')),
       ?4, ?5, ?6, ?6, ?7, json_object('distanceM', json_extract(route_json, '$.distanceM'), 'legs', json(json_extract(route_json, '$.legs'))),
       (SELECT s.id FROM recommendation_snapshots s, json_each(s.snapshot_json, '$.routes') sr
         WHERE s.owner_id = routes.owner_id AND s.id = ?8 AND json_extract(sr.value, '$.id') = routes.id
         AND json_extract(sr.value, '$.sourceHash') = json_extract(routes.route_json, '$.sourceHash')
         AND EXISTS (SELECT 1 FROM json_each(s.snapshot_json, '$.dates') WHERE value = ?4) LIMIT 1)
       FROM routes WHERE owner_id = ?9 AND id = ?10 AND version = ?11
       AND NOT EXISTS (SELECT 1 FROM ride_tombstones WHERE owner_id = ?9 AND idempotency_key = ?2)
      ON CONFLICT(owner_id, idempotency_key) DO NOTHING",
      &[id.clone(),key.clone(),hash.clone(),date,zone,timestamp,plan_json,null(recommendation),owner.clone(),route.clone(),version])?;
    let args = [owner.clone(), key];
    let read = c.statement(&format!("{SELECT} AND r.idempotency_key=?"), &args)?;
    let tombstone = c.statement(
        "SELECT 1 FROM ride_tombstones WHERE owner_id=? AND idempotency_key=?",
        &args,
    )?;
    let exists = c.statement(
        "SELECT 1 FROM routes WHERE owner_id=? AND id=?",
        &[owner.clone(), route],
    )?;
    let result = task!(
        c.db,
        "batch",
        Array::of4(&insert, &read, &tombstone, &exists)
    )?;
    if rows(&result, 2)?.length() > 0 {
        return Err(c.error(
            409,
            "RIDE_UNDONE",
            "This logging action was undone. Use a new idempotency key for a new ride.",
        ));
    }
    let row = rows(&result, 1)?.get(0);
    if !row.is_truthy() {
        return Err(if rows(&result, 3)?.length() > 0 {
            c.error(
                409,
                "ROUTE_VERSION_CONFLICT",
                "Read the current route version before recording a ride.",
            )
        } else {
            c.error(404, "ROUTE_NOT_FOUND", "The route was not found.")
        });
    }
    if get(&row, "request_hash") != hash {
        return Err(c.error(
            409,
            "IDEMPOTENCY_CONFLICT",
            "This key was used for another logging action.",
        ));
    }
    let ride_id = get(&row, "id");
    let created = ride_id == id;
    c.set_header("Location", format!("/rides/{}", string(&ride_id)?))?;
    c.respond(
        obj! {"ride"=>call!(c.host,"publicRide",row)?,"replayed"=>!created},
        if created { 201 } else { 200 },
    )
}

async fn list(c: &Request) -> Result {
    let query = c.query("rideList")?;
    let route = null(get(&query, "routeId"));
    let limit = number(&get(&query, "limit"))? as u32;
    let cursor = get(&query, "cursor");
    let mut args = vec![c.owner.clone()];
    let filter = if route.is_null() {
        ""
    } else {
        args.push(route.clone());
        " AND r.route_id=?"
    };
    let summary=c.statement(&format!("SELECT COUNT(*) AS rideCount, MAX(ridden_on) AS lastRiddenOn FROM rides r WHERE r.owner_id=?{filter}"),&args)?;
    let after = if cursor.is_truthy() {
        let invalid = || {
            c.error(
                400,
                "INVALID_CURSOR",
                "Use the returned cursor with the same filters.",
            )
        };
        let parsed = call!(c.host, "decodeRideCursor", cursor)
            .and_then(|raw| c.validate("rideCursor", &raw))
            .map_err(|_| invalid())?;
        if get(&parsed, "routeId") != route {
            return Err(invalid());
        }
        let date = get(&parsed, "date");
        args.extend([date.clone(), date, get(&parsed, "id")]);
        " AND (r.ridden_on < ? OR (r.ridden_on = ? AND r.id > ?))"
    } else {
        ""
    };
    args.push((limit + 1).into());
    let page = c.statement(
        &format!("{SELECT}{filter}{after} ORDER BY r.ridden_on DESC, r.id LIMIT ?"),
        &args,
    )?;
    let revision = c.statement(REVISION, std::slice::from_ref(&c.owner))?;
    let batch = task!(c.db, "batch", Array::of3(&page, &summary, &revision))?;
    let page = rows(&batch, 0)?;
    let next = if page.length() > limit {
        page.pop();
        let last = page.get(limit - 1);
        call!(
            c.host,
            "encodeRideCursor",
            obj! {"date"=>get(&last,"ridden_on"),"id"=>get(&last,"id"),"routeId"=>route}
        )?
    } else {
        Value::NULL
    };
    c.json(obj!{"rides"=>call!(c.host,"publicRides",page)?,"nextCursor"=>next,
        "summary"=>rows(&batch,1)?.get(0),"historyRevision"=>coalesce(get(&rows(&batch,2)?.get(0),"revision"),0.into()),"limit"=>limit})
}

async fn summaries(c: &Request) -> Result {
    let ids = array(&get(&c.body("rideSummaries").await?, "routeIds"))?;
    // Drive the indexed route lookups from the input array. This preserves
    // request order without allocating a second map on the Worker.
    let summary=c.statement("SELECT r.id AS routeId,
      (SELECT COUNT(*) FROM rides h WHERE h.owner_id = r.owner_id AND h.route_id = r.id) AS rideCount,
      (SELECT json_object('id', h.id, 'riddenOn', h.ridden_on, 'timeZone', h.time_zone,
        'routeVersion', json_extract(h.route_snapshot, '$.version'))
       FROM rides h WHERE h.owner_id = r.owner_id AND h.route_id = r.id
       ORDER BY h.ridden_on DESC, h.id LIMIT 1) AS latest
      FROM json_each(?1) as requested CROSS JOIN routes r
      WHERE r.owner_id=?2 AND r.id=requested.value ORDER BY requested.key",
      &[JSON::stringify(&ids)?.into(),c.owner.clone()])?;
    let revision = c.statement(REVISION, std::slice::from_ref(&c.owner))?;
    let batch = task!(c.db, "batch", Array::of2(&summary, &revision))?;
    let rows_by_route = rows(&batch, 0)?;
    if ids.length() != rows_by_route.length() {
        return Err(c.error(404, "ROUTE_NOT_FOUND", "One or more routes were not found."));
    }
    c.json(
        obj! {"summaries"=>call!(c.host,"publicSummaries",rows_by_route)?,
        "historyRevision"=>coalesce(get(&rows(&batch,1)?.get(0),"revision"),0.into())},
    )
}

async fn correct(c: &Request, id: Value) -> Result {
    let input = c.body("correctRide").await?;
    let at = date_checked(c, &input)?;
    let update=c.statement("UPDATE rides SET
        experience_json = CASE WHEN (ridden_on <> ?1 OR time_zone <> ?2) AND experience_json IS NOT NULL THEN json_set(experience_json, '$.timing', NULL) ELSE experience_json END,
        experience_version = experience_version + CASE WHEN ridden_on <> ?1 OR time_zone <> ?2 THEN 1 ELSE 0 END,
        recommendation_id = CASE WHEN ridden_on <> ?1 OR time_zone <> ?2 THEN NULL ELSE recommendation_id END,
        plan_json = CASE WHEN ridden_on <> ?1 OR time_zone <> ?2 THEN NULL ELSE plan_json END, ridden_on = ?1, time_zone = ?2, version = version + 1, updated_at = ?3
        WHERE owner_id = ?4 AND id = ?5 AND version = ?6
        RETURNING *, (source_hash IN (SELECT source_hash FROM ride_geometries WHERE owner_id = ?4)) AS geometry_available",
        &[get(&input,"riddenOn"),get(&input,"timeZone"),at,c.owner.clone(),id.clone(),get(&input,"expectedVersion")])?;
    let exists = c.statement(
        "SELECT 1 FROM rides WHERE owner_id=? AND id=?",
        &[c.owner.clone(), id],
    )?;
    let batch = task!(c.db, "batch", Array::of2(&update, &exists))?;
    if rows(&batch, 1)?.length() == 0 {
        return Err(missing(c));
    }
    let row = rows(&batch, 0)?.get(0);
    if !row.is_truthy() {
        return Err(c.error(
            409,
            "RIDE_VERSION_CONFLICT",
            "Read the current ride before correcting it.",
        ));
    }
    c.json(obj! {"ride"=>call!(c.host,"publicRide",row)?})
}

async fn geometry(c: &Request, id: Value) -> Result {
    let input = c.read("geometry", 6_000_000).await?;
    let row = get_ride(c, &id).await?;
    if !row.is_truthy() {
        return Err(missing(c));
    }
    let version = get(&input, "expectedVersion");
    if get(&row, "version") != version {
        return Err(c.error(
            409,
            "RIDE_VERSION_CONFLICT",
            "Read the current ride before enriching geometry.",
        ));
    }
    let parsed = task!(c.host, "importGpx", get(&input, "gpx"))?;
    if get(&parsed, "sourceHash") != get(&row, "source_hash") {
        return Err(c.error(
            409,
            "ROUTE_CONTENT_MISMATCH",
            "Supply the exact GPX version recorded for this ride.",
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
    let insert = c.statement(
        "INSERT INTO ride_geometries (owner_id,source_hash,geometry_json)
        SELECT owner_id,source_hash,? FROM rides WHERE owner_id=? AND id=? AND version=?
        ON CONFLICT DO NOTHING",
        &[
            JSON::stringify(&geometry)?.into(),
            c.owner.clone(),
            id.clone(),
            version.clone(),
        ],
    )?;
    let check = c.statement(
        "SELECT version FROM rides WHERE owner_id=? AND id=?",
        &[c.owner.clone(), id],
    )?;
    let batch = task!(c.db, "batch", Array::of2(&insert, &check))?;
    let current = rows(&batch, 1)?.get(0);
    if !current.is_truthy() {
        return Err(missing(c));
    }
    if get(&current, "version") != version {
        return Err(c.error(
            409,
            "RIDE_VERSION_CONFLICT",
            "The ride changed during enrichment.",
        ));
    }
    set(&row, "geometry_available", 1);
    c.json(obj! {"ride"=>call!(c.host,"publicRide",row)?})
}

pub async fn handle(c: &Request, op: Operation) -> Result {
    match op {
        PostRides => create(c).await,
        GetRides => list(c).await,
        PostRidesSummaries => summaries(c).await,
        GetRidesId => {
            let row = get_ride(c, &c.id()?).await?;
            if !row.is_truthy() {
                return Err(missing(c));
            }
            c.json(obj! {"ride"=>call!(c.host,"publicRide",row)?})
        }
        DeleteRidesId => {
            c.run(
                "DELETE FROM rides WHERE owner_id=? AND id=?",
                &[c.owner.clone(), c.id()?],
            )
            .await?;
            c.empty(204)
        }
        PatchRidesId => correct(c, c.id()?).await,
        PutRidesIdGeometry => geometry(c, c.id()?).await,
        _ => experience::handle(c, op).await,
    }
}

mod overlap;
