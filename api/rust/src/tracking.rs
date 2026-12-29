//! Tracking operations share one owner-scoped store with the monitor queue.
use crate::{
    bridge::*,
    router::Operation::{self, *},
};
use js_sys::{Array, JSON};

macro_rules! params {
    ($($arg:expr),* $(,)?) => { [$(Value::from($arg)),*] };
}

mod comparison;
mod devices;
mod monitor;
mod mutations;
mod pages;
mod policy;
mod references;
mod refresh;

fn changed(result: &Value) -> bool {
    get(&get(result, "meta"), "changes").is_truthy()
}
fn json(value: &Value) -> Result {
    Ok(JSON::stringify(value)?.into())
}
fn parse(c: &Request, text: Value) -> Result {
    call!(get(&c.host, "trackingJson"), "parse", text)
}
fn uuid(c: &Request) -> Result {
    call!(c.host, "trackingUuid")
}
fn missing(c: &Request) -> Value {
    c.error(
        404,
        "TRACKED_RIDE_NOT_FOUND",
        "The tracked ride was not found.",
    )
}
fn inactive(c: &Request) -> Value {
    c.error(409, "TRACKING_INACTIVE", "This plan is no longer active.")
}
fn active(row: &Value, now: &Value) -> bool {
    get(row, "state") == "active" && get(row, "finish_at").gt(now)
}
fn original(context: &Value) -> Value {
    coalesce(
        get(&get(context, "inputs"), "0"),
        get(context, "pinnedInput"),
    )
}

async fn exists(c: &Request, id: &Value) -> Result<bool> {
    Ok(c.first(
        "SELECT 1 FROM tracked_rides WHERE owner_id = ? AND id = ?",
        &params![&c.owner, id],
    )
    .await?
    .is_truthy())
}

async fn load(c: &Request, id: &Value) -> Result {
    c.first("SELECT p.*,a.assessment_json AS latest_json FROM tracked_rides p
        LEFT JOIN tracking_assessments a ON a.owner_id = p.owner_id AND a.plan_id = p.id AND a.id = p.latest_id
        WHERE p.owner_id = ? AND p.id = ?",&params![&c.owner,id]).await
}

async fn require(c: &Request, id: &Value) -> Result {
    let row = load(c, id).await?;
    if !row.is_truthy() {
        return Err(missing(c));
    }
    Ok(row)
}

async fn account(c: &Request, now: &Value) -> Result {
    let account=c.first("SELECT a.version,p.id,p.finish_at FROM tracking_accounts a
        LEFT JOIN tracked_rides p ON p.owner_id = a.owner_id AND p.id = a.active_id WHERE a.owner_id = ?",&params![&c.owner]).await?;
    let finish = get(&account, "finish_at");
    let expired = finish.is_truthy() && finish.le(now);
    let version = get(&account, "version").as_f64().unwrap_or(0.) + f64::from(expired);
    Ok(
        obj! {"trackingVersion"=>version,"activeTrackedRideId"=>if expired{Value::NULL}else{null(get(&account,"id"))}},
    )
}

fn projection(
    c: &Request,
    row: &Value,
    now: &Value,
    refresh_at: Value,
    fresh_until: Value,
) -> Result {
    let expired = get(row, "state") == "active" && get(row, "finish_at").le(now);
    let lease = get(row, "lease_until");
    let running = lease.is_truthy() && lease.gt(now);
    let result = get(row, "refresh_result");
    let interrupted = result == "checking" && !running;
    Ok(obj! {
        "id"=>get(row,"id"),"routeId"=>get(row,"route_id"),"departureAt"=>get(row,"departure_at"),
        "finishAt"=>get(row,"finish_at"),"timeZone"=>get(row,"time_zone"),"createdAt"=>get(row,"created_at"),
        "state"=>if expired{"inactive".into()}else{get(row,"state")},
        "endedAt"=>get(row,if expired{"finish_at"}else{"ended_at"}),
        "endedReason"=>if expired{"expired".into()}else{get(row,"ended_reason")},
        "version"=>get(row,"version"),"alerts"=>call!(c.host,"readAlerts",get(row,"alerts_json"))?,
        "refresh"=>obj!{
            "result"=>if running{"in_progress".into()}else if interrupted{"unavailable".into()}else{result},
            "reasonCode"=>if interrupted{"refresh_interrupted".into()}else{get(row,"refresh_reason")},
            "lastAttemptAt"=>get(row,"last_attempt_at"),"lastSuccessfulAssessmentAt"=>get(row,"last_success_at"),
            "refreshAt"=>null(refresh_at),"assessmentFreshUntil"=>null(fresh_until),
            "closed"=>get(row,"departure_at").le(now)||!active(row,now)
        }
    })
}

fn public_ride(c: &Request, row: &Value, now: &Value, features: Value) -> Result {
    let baseline = parse(c, get(row, "baseline_json"))?;
    let latest = get(row, "latest_json");
    let latest = if latest.is_truthy() {
        parse(c, latest)?
    } else {
        Value::NULL
    };
    let context = get(&latest, "context");
    let fresh = get(&context, "assessmentFreshUntil");
    let refresh_at = get(&get(&context, "weather"), "refreshAt");
    let projected = projection(c, row, now, refresh_at, fresh.clone())?;
    let successful = get(&get(&projected, "refresh"), "result") == "assessed"
        && fresh.is_truthy()
        && fresh.gt(now);
    let mut kind = Value::NULL;
    let mut comparison = Value::NULL;
    let mut known = Value::NULL;
    if latest.is_truthy() {
        kind = if successful { "current" } else { "last_known" }.into();
        let change = call!(c.host, "compareTracking", &baseline, &latest)?;
        known = obj! {"asOf"=>get(&context,"generatedAt"),"comparison"=>&change};
        if successful {
            comparison = change
        }
    }
    set(&projected, "baseline", baseline);
    set(&projected, "latestAssessment", latest);
    set(&projected, "latestAssessmentKind", kind);
    set(&projected, "comparison", comparison);
    set(&projected, "lastKnownComparison", known);
    set(&projected, "capabilities", features);
    Ok(projected)
}

#[wasm_bindgen::prelude::wasm_bindgen]
pub fn project_tracking(host: Value, row: Value, now: Value, features: Value) -> Result {
    public_ride(&Request::new(host), &row, &now, features)
}

async fn detail(c: &Request, row: &Value, now: &Value, fields: Value, status: u16) -> Result {
    let ride = public_ride(c, row, now, devices::capabilities(c)?)?;
    let response = extend(&obj! {"ride"=>ride}, &fields);
    c.respond(extend(&response, &account(c, now).await?), status)
}

pub async fn handle(c: &Request, op: Operation) -> Result {
    match op {
        GetNotificationsOpen => {
            c.set_header("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")?;
            c.set_header("X-Content-Type-Options", "nosniff")?;
            call!(c.host, "html", get(&c.host, "browserHtml"))
        }
        GetNotificationsPageJs => {
            c.set_header("Content-Type", "text/javascript; charset=utf-8")?;
            c.set_header("X-Content-Type-Options", "nosniff")?;
            call!(c.host, "body", get(&c.host, "browserScript"))
        }
        GetPushDevicesConfig | GetPushDevices | DeletePushDevicesId | PutPushDevicesId
        | PatchPushDevicesId => devices::handle(c, op).await,
        GetTrackedRidesIdNotifications | GetTrackedRidesIdAssessments => {
            pages::history(c, op == GetTrackedRidesIdNotifications).await
        }
        GetTrackedRides => pages::rides(c).await,
        GetTrackedRidesId | PostTrackedRidesIdRefresh => {
            let id = c.id()?;
            let row = if op == GetTrackedRidesId {
                require(c, &id).await?
            } else {
                refresh::run(c, &id).await?
            };
            detail(c, &row, &c.iso()?, obj! {}, 200).await
        }
        PostTrackedRides => mutations::create(c).await,
        PatchTrackedRidesId => mutations::edit(c).await,
        DeleteTrackedRidesId => mutations::stop(c).await,
        _ => Err(c.missing()),
    }
}
fn iso(ms: f64) -> Result {
    call!(js_sys::Date::new(&ms.into()), "toISOString")
}
