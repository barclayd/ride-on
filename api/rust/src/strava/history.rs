//! Retained history is date-only. Evidence can suggest a route only while
//! fresh and from the same grant generation. Keep those filters on every read.
use super::*;

const SOURCE:&str="WITH evidence AS (
    SELECT * FROM strava_activity_cache WHERE owner_id=?1 AND expires_at>?2 AND fetched_at>?3
  ), ride_rows AS (
    SELECT h.*,a.match_json FROM strava_ride_history h LEFT JOIN evidence a
    ON a.activity_id=h.activity_id AND a.generation=h.generation WHERE h.owner_id=?1
    UNION ALL
    SELECT owner_id,generation,activity_id,ridden_on,primary_route_id,decision,version,fetched_at,match_json
    FROM evidence a WHERE
    NOT EXISTS(SELECT 1 FROM strava_ride_history h WHERE h.owner_id=a.owner_id AND h.activity_id=a.activity_id))";

fn missing(c: &Request) -> Value {
    c.error(
        404,
        "NOT_FOUND",
        "This ride or saved route is not available.",
    )
}

fn retention() -> Value {
    obj! {"mode"=>"ride_date","activityMetricsStored"=>false}
}

fn cache() -> Value {
    obj! {"mode"=>"temporary","maximumAgeDays"=>7,"maximumVerificationAgeHours"=>48}
}

fn now(c: &Request) -> Result<f64> {
    number(&call!(c.now()?, "getTime")?)
}

fn evidence_window(c: &Request, at: f64) -> Result<[Value; 3]> {
    Ok([
        c.owner.clone(),
        at.into(),
        (at - number(&get(&c.host, "stravaFreshness"))?).into(),
    ])
}

async fn ensure_route(c: &Request, id: &Value) -> Result<()> {
    if !c
        .first(
            "SELECT 1 FROM routes WHERE owner_id=? AND id=?",
            &[c.owner.clone(), id.clone()],
        )
        .await?
        .is_truthy()
    {
        return Err(missing(c));
    }
    Ok(())
}

struct Page {
    date: Value,
    id: Value,
    status: Value,
    limit: u32,
}
impl Page {
    fn read(c: &Request, schema: &str) -> Result<Self> {
        let query = c.query(schema)?;
        let cursor = get(&query, "cursor");
        let position = if cursor.is_truthy() {
            call!(c.host, "decodeRideCursor", cursor)
                .and_then(|raw| c.validate("historyCursor", &raw))
                .map_err(|_| c.error(400, "BAD_REQUEST", "Invalid history cursor."))?
        } else {
            Value::NULL
        };
        Ok(Self {
            date: null(get(&position, "0")),
            id: null(get(&position, "1")),
            status: get(&query, "status"),
            limit: number(&get(&query, "limit"))? as u32,
        })
    }
    // Remove the look-ahead row before serializing. The cursor always names
    // the last row returned to the client.
    fn trim(&self, c: &Request, rows: &Array, date: &'static str, id: &'static str) -> Result {
        if rows.length() <= self.limit {
            return Ok(Value::NULL);
        }
        rows.pop();
        let last = rows.get(self.limit - 1);
        call!(
            c.host,
            "encodeRideCursor",
            Array::of2(&get(&last, date), &get(&last, id))
        )
    }
}

async fn routes(c: &Request) -> Result {
    let page = Page::read(c, "historyPage")?;
    // Resolve the latest activity in the same read snapshot as the counts.
    // The strava_ride_dates index already provides the tie-break order.
    let rows=c.rows("WITH page AS (
        SELECT a.primary_route_id AS routeId,r.name AS routeName,COUNT(*) AS rideCount,
        MAX(a.ridden_on) AS lastRiddenOn,MIN(a.ridden_on) AS firstRiddenOn
        FROM strava_ride_history a JOIN routes r ON r.owner_id=a.owner_id AND r.id=a.primary_route_id
        WHERE a.owner_id=?1 AND a.decision!='dismissed'
        GROUP BY a.primary_route_id HAVING (?2 IS NULL OR MAX(a.ridden_on)<?2 OR (MAX(a.ridden_on)=?2 AND a.primary_route_id>?3))
        ORDER BY lastRiddenOn DESC,routeId LIMIT ?4)
      SELECT p.*,h.activity_id,h.ridden_on,h.primary_route_id,h.decision,h.version
      FROM page p JOIN strava_ride_history h ON h.owner_id=?1 AND h.activity_id=(
        SELECT activity_id FROM strava_ride_history WHERE owner_id=?1 AND primary_route_id=p.routeId
        AND decision!='dismissed' ORDER BY ridden_on DESC,activity_id LIMIT 1)
      ORDER BY p.lastRiddenOn DESC,p.routeId",
      &[c.owner.clone(),page.date.clone(),page.id.clone(),(page.limit+1).into()]).await?;
    let next = page.trim(c, &rows, "lastRiddenOn", "routeId")?;
    let routes = Array::new();
    for row in rows.iter() {
        routes.push(&obj!{
            "routeId"=>get(&row,"routeId"),"routeName"=>get(&row,"routeName"),
            "rideCount"=>get(&row,"rideCount"),"lastRiddenOn"=>get(&row,"lastRiddenOn"),
            "firstRiddenOn"=>get(&row,"firstRiddenOn"),"mostRecentRide"=>call!(c.host,"presentRideDate",row)?
        });
    }
    c.json(obj! {"routes"=>routes,"nextCursor"=>next,"retention"=>retention()})
}

async fn list(c: &Request, by_route: bool) -> Result {
    let route = if by_route {
        let id = c.id()?;
        ensure_route(c, &id).await?;
        id
    } else {
        Value::UNDEFINED
    };
    let page = Page::read(
        c,
        if by_route {
            "historyPage"
        } else {
            "historyFilter"
        },
    )?;
    let rows = if by_route {
        c.rows("SELECT * FROM strava_ride_history WHERE owner_id=?1 AND primary_route_id=?2
            AND decision!='dismissed' AND (?3 IS NULL OR ridden_on<?3 OR (ridden_on=?3 AND activity_id>?4))
            ORDER BY ridden_on DESC,activity_id LIMIT ?5",
            &[c.owner.clone(),route.clone(),page.date.clone(),page.id.clone(),(page.limit+1).into()]).await?
    } else {
        let [owner, at, fresh] = evidence_window(c, now(c)?)?;
        c.rows(
            &format!(
                "{SOURCE} SELECT * FROM ride_rows
            WHERE (?4='all' OR (decision='automatic' AND primary_route_id IS NULL
                AND json_extract(match_json,'$.status')='suggested'))
            AND (?5 IS NULL OR ridden_on<?5 OR (ridden_on=?5 AND activity_id>?6))
            ORDER BY ridden_on DESC,activity_id LIMIT ?7"
            ),
            &[
                owner,
                at,
                fresh,
                page.status.clone(),
                page.date.clone(),
                page.id.clone(),
                (page.limit + 1).into(),
            ],
        )
        .await?
    };
    let next = page.trim(c, &rows, "ridden_on", "activity_id")?;
    c.json(
        obj! {"routeId"=>route,"rides"=>call!(c.host,"presentRideDates",rows)?,
        "nextCursor"=>next,"retention"=>retention()},
    )
}

async fn detail(c: &Request) -> Result {
    let id = c.validate("stravaId", &c.param)?;
    let [owner, at, fresh] = evidence_window(c, now(c)?)?;
    let args = [owner, at, fresh, id];
    let ride = c.statement(
        &format!("{SOURCE} SELECT * FROM ride_rows WHERE activity_id=?4"),
        &args,
    )?;
    let evidence=c.statement("SELECT * FROM strava_activity_cache WHERE owner_id=?1 AND expires_at>?2 AND fetched_at>?3 AND activity_id=?4",&args)?;
    let result = task!(c.db, "batch", Array::of2(&ride, &evidence))?;
    let row = get(&get(&get(&result, "0"), "results"), "0");
    if !row.is_truthy() {
        return Err(missing(c));
    }
    let evidence = get(&get(&get(&result, "1"), "results"), "0");
    c.json(obj! {"ride"=>call!(c.host,"presentRideDate",row)?,
    "evidence"=>if evidence.is_truthy(){call!(c.host,"presentActivity",evidence)?}else{Value::NULL},
    "retention"=>retention(),"cache"=>cache()})
}

async fn correct(c: &Request) -> Result {
    let id = c.validate("stravaId", &c.param)?;
    let input = c.body("historyChoice").await?;
    let [owner, at, fresh] = evidence_window(c, now(c)?)?;
    let route = get(&input, "routeId");
    let version = get(&input, "expectedVersion");
    let decision = if route.is_null() {
        "dismissed"
    } else {
        ensure_route(c, &route).await?;
        "confirmed"
    };
    // Keep the correction after temporary evidence expires. changes() gates
    // the second write on a successful compare-and-swap in this transaction.
    let update=c.statement(&format!("{SOURCE} INSERT INTO strava_ride_history(owner_id,generation,activity_id,ridden_on,primary_route_id,decision,version,verified_at)
        SELECT owner_id,generation,activity_id,ridden_on,?4,?5,version+1,verified_at FROM ride_rows
        WHERE activity_id=?6 AND version=?7 AND (?4 IS NULL OR EXISTS(SELECT 1 FROM routes WHERE owner_id=?1 AND id=?4))
        ON CONFLICT(owner_id,activity_id) DO UPDATE SET primary_route_id=excluded.primary_route_id,decision=excluded.decision,version=excluded.version
        RETURNING *"),&[owner.clone(),at.clone(),fresh.clone(),route,decision.into(),id.clone(),version.clone()])?;
    let sync=c.statement("UPDATE strava_activity_cache SET primary_route_id=h.primary_route_id,decision=h.decision,version=h.version,reviewed_at=?
        FROM strava_ride_history h WHERE strava_activity_cache.owner_id=h.owner_id AND strava_activity_cache.activity_id=h.activity_id
        AND h.owner_id=? AND h.activity_id=? AND h.version=? AND changes()=1",
        &[at.clone(),owner.clone(),id.clone(),(number(&version)?+1.).into()])?;
    let batch = task!(c.db, "batch", Array::of2(&update, &sync))?;
    let row = get(&get(&get(&batch, "0"), "results"), "0");
    if !row.is_truthy() {
        let existing = c
            .first(
                &format!("{SOURCE} SELECT version FROM ride_rows WHERE activity_id=?4"),
                &[owner, at, fresh, id],
            )
            .await?;
        if !existing.is_truthy() {
            return Err(missing(c));
        }
        return Err(c.error(
            409,
            "STRAVA_RIDE_VERSION_CONFLICT",
            "This ride changed. Reload it before saving your choice.",
        ));
    }
    c.json(obj! {"ride"=>call!(c.host,"presentRideDate",row)?,"retention"=>retention()})
}

async fn imports(c: &Request) -> Result {
    let args = std::slice::from_ref(&c.owner);
    let session=c.statement("SELECT initialized_at,last_scan_at,requested_after,requested_before FROM strava_import_sessions WHERE owner_id=?",args)?;
    let jobs=c.statement("SELECT COUNT(*) AS pendingJobs, COALESCE(SUM(CASE WHEN last_error IS NOT NULL THEN 1 ELSE 0 END),0) AS retryingJobs,
        MIN(due_at) AS nextAttemptAt FROM strava_import_jobs WHERE owner_id=? AND revision>completed_revision",args)?;
    let errors = c.statement(
        "SELECT last_error AS code,COUNT(*) AS jobs FROM strava_import_jobs
        WHERE owner_id=? AND last_error IS NOT NULL GROUP BY last_error LIMIT 10",
        args,
    )?;
    let active = c.statement("SELECT 1 FROM strava_connections WHERE owner_id=?", args)?;
    let batch = array(&task!(
        c.db,
        "batch",
        Array::of4(&session, &jobs, &errors, &active)
    )?)?;
    let rows = |index| get(&batch.get(index), "results");
    c.json(obj!{"errors"=>rows(2),"connected"=>get(&rows(3),"0").is_truthy(),
        "session"=>null(get(&rows(0),"0")),"jobs"=>get(&rows(1),"0"),"cache"=>cache(),"retention"=>retention()})
}

async fn import(c: &Request) -> Result {
    let input = c.body("stravaImport").await?;
    let at = now(c)?;
    let day = number(&get(&c.host, "stravaDay"))?;
    let before = get(&input, "before")
        .as_string()
        .map_or(at, |s| Date::parse(&s));
    let after = get(&input, "after")
        .as_string()
        .map_or(before - 90. * day, |s| Date::parse(&s));
    let first = (after / 1000.).floor();
    let last = (before / 1000.).floor();
    if !first.is_finite()
        || !last.is_finite()
        || after < 0.
        || before > at
        || before - after > 366. * day
        || first >= last
    {
        return Err(c.error(
            400,
            "BAD_REQUEST",
            "Choose a past interval of up to 366 days.",
        ));
    }
    let row = connection(c).await?;
    if !row.is_truthy() {
        return Err(c.error(
            409,
            "STRAVA_NOT_CONNECTED",
            "Connect Strava before importing rides.",
        ));
    }
    throttle(c, "import", &c.owner, 4.).await?;
    task!(c.host, "initializeImports", &c.db, &row, at)?;
    if !task!(c.host, "scheduleScan", &c.db, row, first, last, at)?.is_truthy() {
        return Err(c.error(
            409,
            "STRAVA_IMPORT_IN_PROGRESS",
            "A history import is already in progress.",
        ));
    }
    task!(c.host, "publishImportJobs", &c.env, c.now()?)?;
    c.respond(obj!{"accepted"=>true,"after"=>Date::new(&after.into()).to_iso_string(),
        "before"=>Date::new(&before.into()).to_iso_string(),"cache"=>cache(),"retention"=>retention()},202)
}

pub(super) async fn handle(c: &Request, op: Operation) -> Result {
    match op {
        GetConnectionsStravaImports => imports(c).await,
        PostConnectionsStravaImports => import(c).await,
        GetHistoryRoutes => routes(c).await,
        GetHistoryRoutesRouteIdRides => list(c, true).await,
        GetHistoryStravaRides => list(c, false).await,
        GetHistoryStravaRidesActivityId => detail(c).await,
        PatchHistoryStravaRidesActivityId => correct(c).await,
        _ => Err(c.missing()),
    }
}
