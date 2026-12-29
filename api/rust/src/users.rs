//! Profile and pause persistence shared by the Worker, MCP and monitoring.
use crate::bridge::*;
use js_sys::{Array, JSON};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(js_name=loadUser)]
pub async fn load(db: Value, id: Value) -> Result {
    let row = task!(
        statement(&db, "SELECT user_json FROM users WHERE id = ?", &[id])?,
        "first"
    )?;
    if !row.is_truthy() {
        return Ok(Value::NULL);
    }
    JSON::parse(&string(&get(&row, "user_json"))?)
}

#[wasm_bindgen(js_name=saveUser)]
pub async fn save(db: Value, user: Value, expected: Option<f64>) -> Result<bool> {
    let id = get(&user, "id");
    let version = get(&user, "version");
    let json = JSON::stringify(&user)?.into();
    let stmt=match expected{
        Some(revision)=>statement(&db,"UPDATE users SET version = ?, user_json = ? WHERE id = ? AND version = ?",&[version,json,id,revision.into()])?,
        None=>statement(&db,"INSERT INTO users (id, version, user_json) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING",&[id,version,json])?,
    };
    Ok(get(&get(&task!(stmt, "run")?, "meta"), "changes") == 1)
}

#[wasm_bindgen(js_name=loadPause)]
pub async fn pause(db: Value, id: Value) -> Result {
    // Resolve the current profile zone in the same read. Monitoring also needs
    // expired pauses to detect plans created during a quiet period.
    task!(
        statement(
            &db,
            "SELECT p.until_date,p.paused_at,
        json_extract(u.user_json, '$.settings.timeZone') AS time_zone
        FROM user_pauses p JOIN users u ON u.id = p.owner_id WHERE p.owner_id = ?",
            &[id]
        )?,
        "first"
    )
}

fn interrupt(c: &Request, batch: &Array, at: &Value) -> Result<()> {
    let id = &c.owner;
    batch.push(&c.statement(
        "UPDATE tracking_monitors SET resume_pending = 1,
        lease_token = NULL,lease_until = NULL,queued_until = NULL,next_due_at = ?
        WHERE owner_id = ? AND EXISTS (SELECT 1 FROM user_pauses WHERE owner_id = ?)",
        &[at.clone(), id.clone(), id.clone()],
    )?);
    batch.push(&c.statement(
        "UPDATE push_deliveries SET status = 'cancelled'
        WHERE status = 'pending' AND notification_id IN
        (SELECT id FROM tracking_notifications WHERE owner_id = ?)
        AND EXISTS (SELECT 1 FROM user_pauses WHERE owner_id = ?)",
        &[id.clone(), id.clone()],
    )?);
    batch.push(&c.statement(
        "UPDATE tracking_notifications SET status = 'cancelled'
        WHERE owner_id = ? AND status = 'pending'
        AND EXISTS (SELECT 1 FROM user_pauses WHERE owner_id = ?)",
        &[id.clone(), id.clone()],
    )?);
    Ok(())
}

pub async fn put_pause(c: &Request, user: Value, until: Value) -> Result {
    let now = c.now()?;
    let at = call!(now, "toISOString")?;
    let zone = get(&get(&user, "settings"), "timeZone");
    call!(c.host, "validatePauseDate", &until, &zone, &now)?;
    let today = call!(c.host, "date", now, zone)?;
    let batch = Array::of1(&c.statement(
        "INSERT INTO user_pauses(owner_id,until_date,paused_at) VALUES (?,?,?)
        ON CONFLICT(owner_id) DO UPDATE SET until_date = excluded.until_date,
        paused_at = CASE WHEN user_pauses.until_date IS NULL OR user_pauses.until_date > ?
        THEN user_pauses.paused_at ELSE excluded.paused_at END",
        &[c.owner.clone(), until, at.clone(), today],
    )?);
    interrupt(c, &batch, &at)?;
    task!(c.db, "batch", batch)
}

pub async fn delete_pause(c: &Request) -> Result {
    let now = c.now()?;
    let at = call!(now, "toISOString")?;
    let pause = task!(c.host, "readPause", &c.db, &c.owner)?;
    let batch = Array::new();
    if call!(c.host, "activePause", &pause, &now)?.is_truthy() {
        interrupt(c, &batch, &at)?;
    } else {
        // Avoid resetting an already resumed plan. Preserve its first quiet
        // assessment if the scheduler missed the entire pause.
        batch.push(&c.statement(
            "UPDATE tracking_monitors SET resume_pending = 1,
            lease_token = NULL,lease_until = NULL,queued_until = NULL,next_due_at = ?
            WHERE owner_id = ? AND state_json IS NULL AND resume_pending = 0
            AND EXISTS (SELECT 1 FROM tracked_rides r WHERE r.owner_id = tracking_monitors.owner_id
                AND r.id = tracking_monitors.plan_id AND r.created_at < ?)",
            &[at, c.owner.clone(), null(get(&pause, "resumesAt"))],
        )?);
    }
    batch.push(&c.statement(
        "DELETE FROM user_pauses WHERE owner_id = ?",
        std::slice::from_ref(&c.owner),
    )?);
    task!(c.db, "batch", batch)
}
