//! One leased revision. Recheck revision, lease and expiry inside each D1
//! write so late Stitch responses cannot undo a newer event or rider edit.
use super::*;
use std::collections::HashSet;

const RETRY: f64 = 900_000.;
const GUARD:&str="EXISTS (SELECT 1 FROM strava_import_jobs WHERE id=? AND revision=? AND lease_id=? AND lease_until>?)";

fn guarded(c: &Request, job: &Value, at: f64, sql: &str, mut args: Vec<Value>) -> Result {
    args.extend([
        get(job, "id"),
        get(job, "revision"),
        get(job, "lease_id"),
        at.into(),
    ]);
    c.statement(sql, &args)
}

async fn release(c: &Request, job: &Value, at: f64, reason: Value) -> Result<()> {
    c.run("UPDATE strava_import_jobs SET lease_id=NULL,lease_until=0,queued_until=0,due_at=?,updated_at=?,last_error=?
        WHERE id=? AND lease_id=?",&[(at+RETRY).into(),at.into(),reason,get(job,"id"),get(job,"lease_id")]).await?;
    Ok(())
}

#[wasm_bindgen(js_name=runStravaJob)]
pub async fn run_job(host: Value, id: Value) -> Result<()> {
    run(&Request::new(host), id).await
}

pub(super) async fn run(c: &Request, id: Value) -> Result<()> {
    if !enabled(c) {
        return Ok(());
    }
    let start = now(c)?;
    let job=c.first("UPDATE strava_import_jobs SET lease_id=?1,lease_until=?2,attempts=attempts+1
        WHERE id=?3 AND completed_revision<revision AND lease_until<=?4 AND due_at<=?4 AND expires_at>?4
        AND (json_extract(payload_json,'$.type')='push' OR COALESCE((SELECT until_at FROM strava_import_backoff WHERE id=1),0)<=?4) RETURNING *",
        &[call!(c.host,"uuid")?,(start+LEASE).into(),id,start.into()]).await?;
    if !job.is_truthy() {
        return Ok(());
    }
    let conn = c
        .first(
            "SELECT * FROM strava_connections WHERE owner_id=?",
            &[get(&job, "owner_id")],
        )
        .await?;
    if !conn.is_truthy() || get(&conn, "generation") != get(&job, "generation") {
        return Ok(());
    }
    if let Err(error) = process(c, &job, &conn).await {
        let app = call!(c.host, "appError", error)?;
        let status = get(&app, "status");
        if status == 429 {
            c.run("INSERT INTO strava_import_backoff VALUES(1,?) ON CONFLICT(id) DO UPDATE SET until_at=MAX(until_at,excluded.until_at)",
                &[(now(c)?+RETRY).into()]).await?;
        }
        if status == 403 || status == 409 {
            c.run(
                "DELETE FROM strava_connections WHERE owner_id=? AND generation=?",
                &[get(&conn, "owner_id"), get(&conn, "generation")],
            )
            .await?;
            return Ok(());
        }
        release(
            c,
            &job,
            now(c)?,
            coalesce(get(&app, "code"), "import_unavailable".into()),
        )
        .await?;
    }
    Ok(())
}

async fn process(c: &Request, job: &Value, conn: &Value) -> Result<()> {
    let input = call!(c.host, "parsePayload", get(job, "payload_json"))?;
    let athlete = string(&get(conn, "athlete_id"))?;
    let grant = String::from(js_sys::encode_uri_component(&string(&get(
        conn, "grant_id",
    ))?));
    let activity = get(&input, "activityId");
    match string(&get(&input, "type"))?.as_str() {
        "verify" => {
            task!(
                c.host,
                "verify",
                format!("/connection/{athlete}?grant={grant}&verify=true")
            )?;
        }
        "scan" => {
            let after = number(&get(&input, "after"))?;
            let before = number(&get(&input, "before"))?;
            let page = number(&get(&input, "page"))?;
            let result=task!(c.host,"page",format!("/import-page/{athlete}?grant={grant}&after={after}&before={before}&page={page}"))?;
            let next = get(&result, "nextPage");
            if !next.is_null() && next != page + 1. {
                return Err("Invalid page sequence".into());
            }
            let at = now(c)?;
            let statements = Array::new();
            let mut seen = HashSet::new();
            for id in array(&get(&result, "activityIds"))?.iter() {
                if seen.insert(string(&id)?) {
                    statements.push(&enqueue(c, conn, "activity", &id, at, Value::NULL)?);
                }
            }
            if statements.length() != 0 {
                task!(c.db, "batch", statements)?;
            }
            if !next.is_null() {
                let update = if number(&next)? > 1000. {
                    guarded(c,job,at,&format!("UPDATE strava_import_jobs SET completed_revision=revision,lease_id=NULL,lease_until=0,
                        queued_until=0,last_error='import_range_too_large',updated_at=? WHERE id=? AND {GUARD}"),vec![at.into(),get(job,"id")])?
                } else {
                    set(&input, "page", next);
                    guarded(c,job,at,&format!("UPDATE strava_import_jobs SET payload_json=?,lease_id=NULL,lease_until=0,queued_until=0,
                        due_at=?,updated_at=?,attempts=0 WHERE id=? AND {GUARD}"),vec![JSON::stringify(&input)?.into(),at.into(),at.into(),get(job,"id")])?
                };
                task!(update, "run")?;
                return Ok(());
            }
        }
        "push" => {
            if !task!(c.host, "deliver", job, activity)?.is_truthy() {
                return release(c, job, now(c)?, "push_unavailable".into()).await;
            }
        }
        "activity" => {
            let id = string(&activity)?;
            let data = task!(
                c.host,
                "activity",
                format!("/import-activity/{athlete}?grant={grant}&activity={id}")
            )?;
            let at = now(c)?;
            if !get(&data, "available").is_truthy() {
                return remove(c, job, conn, &id, at).await;
            }
            if get(&data, "activityId") != activity
                || Date::parse(&string(&get(&data, "startedAt"))?) > at
            {
                return Err("Invalid activity".into());
            }
            save(c, job, conn, &id, &data, at).await?;
        }
        _ => return Err("Invalid payload".into()),
    }
    let at = now(c)?;
    let finish=guarded(c,job,at,&format!("UPDATE strava_import_jobs SET completed_revision=revision,
        lease_id=NULL,lease_until=0,queued_until=0,updated_at=?,last_error=NULL WHERE id=? AND {GUARD}"),vec![at.into(),get(job,"id")])?;
    task!(finish, "run")?;
    Ok(())
}

async fn remove(c: &Request, job: &Value, conn: &Value, id: &str, at: f64) -> Result<()> {
    let owner = get(conn, "owner_id");
    let generation = get(conn, "generation");
    let args = vec![owner.clone(), id.into(), generation.clone()];
    let history=guarded(c,job,at,&format!("DELETE FROM strava_ride_history WHERE owner_id=? AND activity_id=? AND generation=? AND {GUARD}"),args.clone())?;
    let evidence=guarded(c,job,at,&format!("DELETE FROM strava_activity_cache WHERE owner_id=? AND activity_id=? AND generation=? AND {GUARD}"),args)?;
    let push=guarded(c,job,at,&format!("DELETE FROM strava_import_jobs WHERE owner_id=? AND generation=? AND job_key=? AND {GUARD}"),
        vec![owner,generation,format!("push:{id}").into()])?;
    let current = guarded(
        c,
        job,
        at,
        &format!("DELETE FROM strava_import_jobs WHERE id=? AND {GUARD}"),
        vec![get(job, "id")],
    )?;
    task!(
        c.db,
        "batch",
        Array::of4(&history, &evidence, &push, &current)
    )?;
    Ok(())
}

async fn save(
    c: &Request,
    job: &Value,
    conn: &Value,
    id: &str,
    data: &Value,
    at: f64,
) -> Result<()> {
    let owner = get(conn, "owner_id");
    let generation = get(conn, "generation");
    let signature = || store::signature(c.db.clone(), c.host.clone(), owner.clone());
    let before = signature().await?;
    let routes = store::saved(c.db.clone(), c.host.clone(), owner.clone()).await?;
    let assessment = call!(c.host, "assess", get(data, "points"), routes)?;
    if before != signature().await? {
        return Err("Routes changed during assessment".into());
    }
    let status = get(&assessment, "status");
    let notification = get(job, "notify_at");
    let notify = if notification.as_f64().is_some_and(|t| t + DAY > at)
        && (status == "matched" || status == "suggested")
    {
        notification
    } else {
        Value::NULL
    };

    // Evidence is temporary. A confirmed or dismissed ride-date decision wins
    // over a later automatic match, including after an evidence refresh.
    let expire=guarded(c,job,at,&format!("DELETE FROM strava_activity_cache WHERE owner_id=? AND activity_id=? AND expires_at<=? AND {GUARD}"),
        vec![owner.clone(),id.into(),at.into()])?;
    let cache=guarded(c,job,at,&format!("INSERT INTO strava_activity_cache(owner_id,generation,activity_id,started_at,ridden_on,
        match_json,decision,primary_route_id,version,reviewed_at,first_seen_at,fetched_at,expires_at,notification_at)
        SELECT ?1,?2,?3,?4,?5,?6,COALESCE(h.decision,'automatic'),
        CASE WHEN h.decision IN ('confirmed','dismissed') THEN h.primary_route_id ELSE ?7 END,
        COALESCE(h.version,0)+1,CASE WHEN h.decision IN ('confirmed','dismissed') THEN ?8 ELSE NULL END,?8,?8,?9,
        CASE WHEN h.activity_id IS NULL THEN ?10 ELSE NULL END
        FROM (SELECT 1) LEFT JOIN strava_ride_history h ON h.owner_id=?1 AND h.activity_id=?3 AND h.generation=?2 WHERE {GUARD}
        ON CONFLICT(owner_id,activity_id) DO UPDATE SET started_at=excluded.started_at,ridden_on=excluded.ridden_on,
        match_json=excluded.match_json,decision=excluded.decision,primary_route_id=excluded.primary_route_id,
        reviewed_at=COALESCE(strava_activity_cache.reviewed_at,excluded.reviewed_at),
        fetched_at=excluded.fetched_at,version=MAX(strava_activity_cache.version+1,excluded.version),
        notification_at=COALESCE(strava_activity_cache.notification_at,excluded.notification_at)"),
        vec![owner.clone(),generation.clone(),id.into(),get(data,"startedAt"),get(data,"riddenOn"),JSON::stringify(&assessment)?.into(),
            get(&assessment,"primaryRouteId"),at.into(),(at+store::TTL).into(),notify])?;
    let history=guarded(c,job,at,&format!("INSERT INTO strava_ride_history(owner_id,generation,activity_id,ridden_on,primary_route_id,decision,version,verified_at)
        SELECT owner_id,generation,activity_id,ridden_on,primary_route_id,decision,version,fetched_at
        FROM strava_activity_cache a WHERE owner_id=? AND activity_id=? AND generation=? AND {GUARD}
        AND (primary_route_id IS NOT NULL OR decision!='automatic' OR EXISTS(SELECT 1 FROM strava_ride_history h WHERE h.owner_id=a.owner_id AND h.activity_id=a.activity_id))
        AND (primary_route_id IS NULL OR EXISTS(SELECT 1 FROM routes r WHERE r.owner_id=a.owner_id AND r.id=a.primary_route_id))
        ON CONFLICT(owner_id,activity_id) DO UPDATE SET ridden_on=excluded.ridden_on,primary_route_id=excluded.primary_route_id,
        decision=excluded.decision,version=excluded.version,verified_at=excluded.verified_at"),vec![owner,id.into(),generation])?;
    task!(c.db, "batch", Array::of3(&expire, &cache, &history))?;
    // Cron recovers a crash here from the durable notification timestamp.
    task!(
        store::push(&c.db, conn, call!(c.host, "uuid")?, id, at)?,
        "run"
    )?;
    Ok(())
}
