//! Strava connection, authorization and history. Stitch owns upstream tokens.
use crate::{
    bridge::*,
    router::Operation::{self, *},
};
use js_sys::{Array, Date, JSON};
mod flow;
mod history;

async fn throttle(c: &Request, action: &str, subject: &Value, max: f64) -> Result<()> {
    let window = (Date::now() / 60_000.).floor();
    let key = task!(
        c.host,
        "stravaDigest",
        format!("{action}:{}", string(subject)?)
    )?;
    let row=c.first("INSERT INTO strava_limits VALUES (?, ?, 1) ON CONFLICT(key) DO UPDATE SET
        window=excluded.window,count=CASE WHEN window=excluded.window THEN count+1 ELSE 1 END RETURNING count",
        &[key,window.into()]).await?;
    if !row.is_truthy() || number(&get(&row, "count"))? > max {
        c.set_header("Retry-After", "60")?;
        return Err(c.error(
            429,
            "STRAVA_RATE_LIMITED",
            "Please wait a minute before trying again.",
        ));
    }
    Ok(())
}

async fn connection(c: &Request) -> Result {
    c.first(
        "SELECT * FROM strava_connections WHERE owner_id=?",
        std::slice::from_ref(&c.owner),
    )
    .await
}

async fn status(c: &Request) -> Result {
    let configured = call!(c.host, "stravaConfigured")?.is_truthy();
    let row = if configured {
        connection(c).await?
    } else {
        Value::NULL
    };
    if !row.is_truthy() {
        return c.json(obj! {"configured"=>configured,"connection"=>Value::NULL});
    }
    let athlete = get(&row, "athlete_id");
    let path = format!(
        "/connection/{}?grant={}",
        string(&athlete)?,
        string(&get(&row, "grant_id"))?
    );
    let (status, private) = match task!(c.host, "stravaAthlete", path) {
        Ok(data) => (
            "connected",
            array(&get(&data, "scopes"))?.includes(&"activity:read_all".into(), 0),
        ),
        Err(err)
            if matches!(
                get(&err, "code").as_string().as_deref(),
                Some("STRAVA_PERMISSION_REQUIRED" | "STRAVA_REAUTHORISATION_REQUIRED")
            ) =>
        {
            ("needs-reauthorisation", false)
        }
        Err(err) => return Err(err),
    };
    c.json(obj! {"configured"=>true,"connection"=>obj!{
        "status"=>status,"athleteId"=>athlete,
        "connectedAt"=>Date::new(&get(&row,"connected_at")).to_iso_string(),
        "privateActivities"=>private
    }})
}

async fn rides(c: &Request) -> Result {
    let page = number(&get(&c.query("stravaPage")?, "page"))?;
    throttle(c, "rides", &c.owner, 30.).await?;
    let row = connection(c).await?;
    if !row.is_truthy() {
        return Err(c.error(
            409,
            "STRAVA_NOT_CONNECTED",
            "Connect Strava to view your completed rides.",
        ));
    }
    let path = format!(
        "/rides/{}?page={page}&grant={}",
        string(&get(&row, "athlete_id"))?,
        string(&get(&row, "grant_id"))?
    );
    let history = task!(c.host, "stravaHistory", path)?;
    // A concurrent disconnect or switch invalidates the upstream response.
    let active = c
        .first(
            "SELECT generation FROM strava_connections WHERE owner_id=?",
            std::slice::from_ref(&c.owner),
        )
        .await?;
    if get(&active, "generation") != get(&row, "generation") {
        return Err(c.error(
            409,
            "STRAVA_NOT_CONNECTED",
            "The Strava connection changed. Please reload.",
        ));
    }
    set(&history, "page", page);
    c.json(history)
}

async fn disconnect(c: &Request) -> Result {
    let args = std::slice::from_ref(&c.owner);
    let flows = c.statement("DELETE FROM strava_flows WHERE owner_id=?", args)?;
    let links = c.statement("DELETE FROM strava_connections WHERE owner_id=?", args)?;
    task!(c.db, "batch", Array::of2(&flows, &links))?;
    c.json(obj!{"disconnected"=>true,"message"=>"Strava is disconnected from Ride On. Ride On’s connection data has been deleted. Stitch’s connection remains available."})
}

pub async fn handle(c: &Request, op: Operation) -> Result {
    match op {
        GetConnectionsStrava => status(c).await,
        GetConnectionsStravaRides => rides(c).await,
        GetIntegrationsStravaAuthorize => flow::authorize(c).await,
        GetIntegrationsStravaCallback => flow::callback(c).await,
        GetIntegrationsStravaDone => call!(
            c.host,
            "stravaText",
            "Return to Ride On to finish connecting Strava."
        ),
        PostConnectionsStravaStart | PostConnectionsStravaComplete => {
            if !call!(c.host, "stravaConfigured")?.is_truthy() {
                return Err(c.error(503, "STRAVA_NOT_CONFIGURED", "Strava is not available yet."));
            }
            if op == PostConnectionsStravaStart {
                flow::start(c).await
            } else {
                flow::complete(c).await
            }
        }
        DeleteConnectionsStrava => disconnect(c).await,
        _ => history::handle(c, op).await,
    }
}

mod matching;

mod import_store;
mod imports;
