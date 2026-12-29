//! D1 outbox and import sessions. Every write is scoped to the active
//! generation so a disconnect and reconnect cannot resurrect stale jobs.
use super::*;
use wasm_bindgen::prelude::*;

pub(super) const DAY: f64 = 86_400_000.;
pub(super) const TTL: f64 = 7. * DAY;

#[wasm_bindgen(js_name=initializeStrava)]
pub async fn initialize(db: Value, connection: Value, at: f64) -> Result<()> {
    let insert=statement(&db,"INSERT INTO strava_import_sessions(owner_id,generation,initialized_at,last_scan_at,requested_after,requested_before)
        SELECT owner_id,generation,?,0,?,? FROM strava_connections WHERE owner_id=? AND generation=?
        ON CONFLICT(owner_id) DO NOTHING",&[at.into(),((at-90.*DAY)/1000.).floor().into(),(at/1000.).floor().into(),
        get(&connection,"owner_id"),get(&connection,"generation")])?;
    task!(insert, "run")?;
    Ok(())
}

#[wasm_bindgen(js_name=scheduleStrava)]
pub async fn scan(
    db: Value,
    host: Value,
    connection: Value,
    after: f64,
    before: f64,
    at: f64,
) -> Result<bool> {
    let payload = Value::from(JSON::stringify(
        &obj! {"type"=>"scan","after"=>after,"before"=>before,"page"=>1},
    )?);
    let owner = get(&connection, "owner_id");
    let generation = get(&connection, "generation");
    let create=statement(&db,"INSERT INTO strava_import_jobs(id,owner_id,generation,job_key,payload_json,due_at,updated_at,expires_at)
        SELECT ?1,owner_id,generation,'scan',?2,?3,?3,?4 FROM strava_import_sessions WHERE owner_id=?5 AND generation=?6
        ON CONFLICT(owner_id,generation,job_key) DO UPDATE SET payload_json=excluded.payload_json,revision=revision+1,
        due_at=excluded.due_at,updated_at=excluded.updated_at,queued_until=0,attempts=0,last_error=NULL
        WHERE revision=completed_revision AND lease_until<=?3 RETURNING id",
        &[call!(host,"uuid")?,payload.clone(),at.into(),(at+TTL).into(),owner.clone(),generation.clone()])?;
    let update=statement(&db,"UPDATE strava_import_sessions SET last_scan_at=?1,requested_after=?2,requested_before=?3
        WHERE owner_id=?4 AND generation=?5 AND EXISTS(SELECT 1 FROM strava_import_jobs WHERE owner_id=?4 AND generation=?5
        AND job_key='scan' AND updated_at=?1 AND payload_json=?6)",
        &[at.into(),after.into(),before.into(),owner,generation,payload])?;
    let batch = task!(db, "batch", Array::of2(&create, &update))?;
    Ok(array(&get(&get(&batch, "0"), "results"))?.length() > 0)
}

#[wasm_bindgen(js_name=enqueueStrava)]
pub fn enqueue(
    db: &Value,
    connection: &Value,
    id: Value,
    key: Value,
    payload: Value,
    at: f64,
    event: Value,
) -> Result {
    statement(db,"INSERT INTO strava_import_jobs(id,owner_id,generation,job_key,payload_json,due_at,updated_at,event_time,notify_at,expires_at)
        SELECT ?1,owner_id,generation,?2,?3,?4,?4,?5,?6,?7 FROM strava_import_sessions WHERE owner_id=?8 AND generation=?9
        ON CONFLICT(owner_id,generation,job_key) DO UPDATE SET revision=revision+1,payload_json=excluded.payload_json,
        due_at=excluded.due_at,updated_at=excluded.updated_at,queued_until=0,event_time=MAX(event_time,excluded.event_time),
        notify_at=COALESCE(notify_at,excluded.notify_at),last_error=NULL
        WHERE excluded.event_time>event_time OR (excluded.event_time=0 AND revision=completed_revision)",
        &[id,key,JSON::stringify(&payload)?.into(),at.into(),coalesce(get(&event,"eventTime"),0.into()),
            null(get(&event,"notifyAt")),(at+TTL).into(),get(connection,"owner_id"),get(connection,"generation")])
}

#[wasm_bindgen(js_name=enqueueStravaPush)]
pub fn push(db: &Value, connection: &Value, id: Value, activity: &str, at: f64) -> Result {
    let payload = obj! {"type"=>"push","activityId"=>activity};
    statement(db,"INSERT INTO strava_import_jobs(id,owner_id,generation,job_key,payload_json,due_at,updated_at,expires_at)
        SELECT ?1,owner_id,generation,?2,?3,?4,?4,?5 FROM strava_activity_cache WHERE owner_id=?6 AND generation=?7 AND activity_id=?8
        AND notification_at>?9 AND reviewed_at IS NULL ON CONFLICT(owner_id,generation,job_key) DO NOTHING",
        &[id,format!("push:{activity}").into(),JSON::stringify(&payload)?.into(),at.into(),(at+TTL).into(),
            get(connection,"owner_id"),get(connection,"generation"),activity.into(),(at-DAY).into()])
}

#[wasm_bindgen(js_name=stravaSavedRoutes)]
pub async fn saved(db: Value, host: Value, owner: Value) -> Result {
    // Keep the 8 MB bound in force before fetching any geometry. Pages are
    // loaded in header order, which is the tie-break order for partial scans.
    let stmt = statement(
        &db,
        "SELECT id,name,version,json_extract(route_json,'$.distanceM') AS distance_m,
        COALESCE(length(json_extract(route_json,'$.geometry')),0) AS geometry_bytes
        FROM routes WHERE owner_id=? ORDER BY id LIMIT 1001",
        std::slice::from_ref(&owner),
    )?;
    let headers = array(&get(&task!(stmt, "all")?, "results"))?;
    let routes = Array::new();
    let mut complete = headers.length() <= 1000;
    let mut size = 0.;
    for start in (0..headers.length()).step_by(20) {
        let ids = Array::new();
        for index in start..(start + 20).min(headers.length()) {
            let row = headers.get(index);
            size += number(&get(&row, "geometry_bytes"))?;
            if size > 8_000_000. {
                complete = false;
                break;
            }
            ids.push(&get(&row, "id"));
        }
        if ids.length() == 0 {
            break;
        }
        let page = statement(
            &db,
            "SELECT id,json_extract(route_json,'$.geometry') AS geometry FROM routes
            WHERE owner_id=? AND id IN (SELECT value FROM json_each(?))",
            &[owner.clone(), JSON::stringify(&ids)?.into()],
        )?;
        let geometries = get(&task!(page, "all")?, "results");
        call!(
            host,
            "appendRoutes",
            &routes,
            headers.slice(start, start + ids.length()),
            geometries
        )?;
        if size > 8_000_000. {
            break;
        }
    }
    Ok(obj! {"routes"=>routes,"complete"=>complete})
}

#[wasm_bindgen(js_name=stravaRouteSignature)]
pub async fn signature(db: Value, host: Value, owner: Value) -> Result {
    let read = statement(
        &db,
        "SELECT id,version FROM routes WHERE owner_id=? ORDER BY id LIMIT 1001",
        &[owner],
    )?;
    task!(host, "digest", get(&task!(read, "all")?, "results"))
}
