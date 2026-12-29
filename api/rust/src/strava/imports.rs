//! Strava import dispatcher and durable queue. A bounded queue reservation is
//! separate from a job lease. Unpublished jobs remain recoverable by cron.
use super::import_store as store;
use super::*;
use store::DAY;
use wasm_bindgen::prelude::*;

mod job;
const LEASE: f64 = 300_000.;

fn now(c: &Request) -> Result<f64> {
    number(&call!(c.now()?, "getTime")?)
}
fn enabled(c: &Request) -> bool {
    get(&c.host, "enabled").is_truthy()
}
fn enqueue(
    c: &Request,
    conn: &Value,
    kind: &str,
    activity: &Value,
    at: f64,
    event: Value,
) -> Result {
    let (key, payload) = if activity.is_truthy() {
        (
            format!("{kind}:{}", string(activity)?),
            obj! {"type"=>kind,"activityId"=>activity},
        )
    } else {
        ("verify".to_owned(), obj! {"type"=>"verify"})
    };
    store::enqueue(
        &c.db,
        conn,
        call!(c.host, "uuid")?,
        key.into(),
        payload,
        at,
        event,
    )
}

async fn accept(c: &Request, event: &Value, at: f64) -> Result<()> {
    if !enabled(c) || !event.is_truthy() {
        return Ok(());
    }
    // An event is a refresh hint, never authoritative activity data.
    let event_time = number(&get(event, "eventTime"))?;
    let ms = event_time * 1000.;
    if ms > at + 300_000. {
        return Ok(());
    }
    let conn = c
        .first(
            "SELECT * FROM strava_connections WHERE athlete_id=?",
            &[get(event, "athleteId")],
        )
        .await?;
    if !conn.is_truthy() || ms < number(&get(&conn, "connected_at"))? - 1000. {
        return Ok(());
    }
    store::initialize(c.db.clone(), conn.clone(), at).await?;
    let notify = if get(event, "aspect") == "create" {
        ms.into()
    } else {
        Value::NULL
    };
    let insert = enqueue(
        c,
        &conn,
        "activity",
        &get(event, "activityId"),
        at,
        obj! {"eventTime"=>event_time,"notifyAt"=>notify},
    )?;
    task!(insert, "run")?;
    Ok(())
}

#[wasm_bindgen(js_name=acceptStravaEvent)]
pub async fn accept_event(host: Value, input: Value, at: f64) -> Result<()> {
    let c = Request::new(host);
    let event = call!(c.host, "parseEvent", input)?;
    accept(&c, &event, at).await
}

async fn default_scan(c: &Request, conn: &Value, at: f64) -> Result<bool> {
    store::scan(
        c.db.clone(),
        c.host.clone(),
        conn.clone(),
        ((at - 90. * DAY) / 1000.).floor(),
        (at / 1000.).floor(),
        at,
    )
    .await
}

#[wasm_bindgen(js_name=startStravaImport)]
pub async fn start(host: Value, conn: Value, at: f64) -> Result<()> {
    let c = Request::new(host);
    if !enabled(&c) {
        return Ok(());
    }
    store::initialize(c.db.clone(), conn.clone(), at).await?;
    default_scan(&c, &conn, at).await?;
    publish(&c, at).await
}

async fn publish(c: &Request, at: f64) -> Result<()> {
    if !enabled(c) {
        return Ok(());
    }
    let jobs=c.rows("UPDATE strava_import_jobs SET queued_until=?1 WHERE id IN
        (SELECT id FROM strava_import_jobs WHERE revision>completed_revision AND due_at<=?2 AND queued_until<=?2 AND lease_until<=?2 AND expires_at>?2
        AND (json_extract(payload_json,'$.type')='push' OR COALESCE((SELECT until_at FROM strava_import_backoff WHERE id=1),0)<=?2)
        ORDER BY CASE WHEN notify_at IS NOT NULL OR job_key LIKE 'push:%' THEN 0 ELSE 1 END,due_at,id LIMIT 50) RETURNING id",
        &[(at+LEASE).into(),at.into()]).await?;
    if jobs.length() == 0 {
        return Ok(());
    }
    let messages = Array::new();
    for row in jobs.iter() {
        messages.push(&obj! {"body"=>obj!{"kind"=>"strava_job","id"=>get(&row,"id")}});
    }
    if task!(c.host, "publish", messages).is_err() {
        call!(c.host, "queueUnavailable")?;
    }
    Ok(())
}

#[wasm_bindgen(js_name=publishStravaJobs)]
pub async fn publish_jobs(host: Value, at: f64) -> Result<()> {
    publish(&Request::new(host), at).await
}

async fn recover(c: &Request, rows: Array, kind: &str, at: f64) -> Result<()> {
    if rows.length() > 0 {
        let inserts = Array::new();
        for row in rows.iter() {
            inserts.push(&enqueue(
                c,
                &row,
                kind,
                &get(&row, "activity_id"),
                at,
                Value::NULL,
            )?);
        }
        task!(c.db, "batch", inserts)?;
    }
    Ok(())
}

#[wasm_bindgen(js_name=dispatchStravaImports)]
pub async fn dispatch(host: Value, at: f64) -> Result<()> {
    let c = Request::new(host);
    // Enforce evidence expiry even while the feature is disabled.
    let cleanup = c.statement(
        "DELETE FROM strava_activity_cache WHERE expires_at<=?",
        &[at.into()],
    )?;
    let prune = c.statement(
        "DELETE FROM strava_import_jobs WHERE expires_at<=?",
        &[at.into()],
    )?;
    task!(c.db, "batch", Array::of2(&cleanup, &prune))?;
    if !enabled(&c) {
        return Ok(());
    }
    let links=c.rows("SELECT c.* FROM strava_connections c LEFT JOIN strava_import_sessions s ON s.owner_id=c.owner_id
        ORDER BY COALESCE(s.last_scan_at,0),c.owner_id LIMIT 50",&[]).await?;
    for conn in links.iter() {
        let owner = get(&conn, "owner_id");
        let generation = get(&conn, "generation");
        store::initialize(c.db.clone(), conn.clone(), at).await?;
        let session=c.first("SELECT last_scan_at,route_signature FROM strava_import_sessions WHERE owner_id=? AND generation=?",
            &[owner.clone(),generation.clone()]).await?;
        if !session.is_truthy() {
            continue;
        }
        let signature = store::signature(c.db.clone(), c.host.clone(), owner.clone()).await?;
        if (number(&get(&session, "last_scan_at"))? <= at - DAY
            || get(&session, "route_signature") != signature)
            && default_scan(&c, &conn, at).await?
        {
            c.run("UPDATE strava_import_sessions SET route_signature=? WHERE owner_id=? AND generation=?",
                &[signature,owner,generation]).await?;
        }
    }
    let stale=c.rows("SELECT owner_id,generation,activity_id FROM (
        SELECT owner_id,generation,activity_id,fetched_at AS verified_at FROM strava_activity_cache WHERE expires_at>?
        UNION ALL SELECT owner_id,generation,activity_id,verified_at FROM strava_ride_history)
        GROUP BY owner_id,generation,activity_id HAVING MAX(verified_at)<=? ORDER BY MAX(verified_at),activity_id LIMIT 100",
        &[at.into(),(at-DAY).into()]).await?;
    recover(&c, stale, "activity", at).await?;
    let pushes=c.rows("SELECT a.owner_id,a.generation,a.activity_id FROM strava_activity_cache a
        WHERE a.notification_at>? AND a.reviewed_at IS NULL AND NOT EXISTS(SELECT 1 FROM strava_import_jobs j WHERE j.owner_id=a.owner_id
        AND j.generation=a.generation AND j.job_key='push:' || a.activity_id) LIMIT 100",&[(at-DAY).into()]).await?;
    recover(&c, pushes, "push", at).await?;
    publish(&c, at).await
}

#[wasm_bindgen(js_name=consumeStravaMessage)]
pub async fn consume(host: Value, body: Value) -> Result<bool> {
    let c = Request::new(host);
    let id = call!(c.host, "parseJobId", &body)?;
    if id.is_truthy() {
        job::run(&c, id).await?
    } else {
        let event = call!(c.host, "parseEvent", body)?;
        if !event.is_truthy() {
            return Ok(false);
        }
        accept(&c, &event, now(&c)?).await?;
    }
    publish(&c, now(&c)?).await?;
    Ok(true)
}
