//! Jobs are leased in D1. Queue order is never used to infer freshness.
//! The final lease release runs after every check, including failed sends.
use super::*;
use wasm_bindgen::prelude::wasm_bindgen;

fn millis(date: &Value) -> Result<f64> {
    number(&call!(date, "getTime")?)
}
fn tick(date: &Value, interval: f64) -> Result {
    // Use the next cron boundary, even if the job finishes a few seconds after this one.
    iso(((millis(date)? / interval).floor() + 1.) * interval)
}

#[wasm_bindgen]
pub async fn dispatch_monitors(host: Value, at: Value) -> Result<()> {
    let c = Request::new(host);
    if get(&c.env, "RIDE_MONITORING") != "enabled" {
        return Ok(());
    }
    let now = &call!(at, "toISOString")?;
    let next = &tick(&at, number(&get(&c.host, "interval"))?)?;
    for _ in 0..10 {
        let rows=c.rows("SELECT owner_id,plan_id FROM tracking_monitors
            WHERE next_due_at <= ? AND (queued_until IS NULL OR queued_until <= ?)
            AND (lease_until IS NULL OR lease_until <= ?) ORDER BY next_due_at,owner_id,plan_id LIMIT 50",
            &params![now,now,now]).await?;
        if rows.length() == 0 {
            break;
        }
        let statements = Array::new();
        for row in rows.iter() {
            statements.push(&c.statement(
                "UPDATE tracking_monitors SET queued_until = ?
                WHERE owner_id = ? AND plan_id = ? AND (queued_until IS NULL OR queued_until <= ?)",
                &params![next, get(&row, "owner_id"), get(&row, "plan_id"), now],
            )?);
        }
        let claims = array(&task!(c.db, "batch", statements)?)?;
        let messages = Array::new();
        for i in 0..rows.length() {
            if changed(&claims.get(i)) {
                let row = rows.get(i);
                messages.push(&obj!{"body"=>obj!{"ownerId"=>get(&row,"owner_id"),"planId"=>get(&row,"plan_id")}});
            }
        }
        if messages.length() != 0 {
            task!(get(&c.env, "RIDE_MONITOR_QUEUE"), "sendBatch", messages)?;
        }
        if rows.length() < 50 {
            break;
        }
    }
    c.run(
        "DELETE FROM push_provider_tokens WHERE issued_at < ?",
        &params![(millis(&at)? / 1000.).floor() - 86400.],
    )
    .await?;
    Ok(())
}

struct Monitor {
    c: Request,
    plan: Value,
    token: Value,
    interval: f64,
}

#[wasm_bindgen]
pub async fn monitor_ride(host: Value, job: Value) -> Result<()> {
    let mut c = Request::new(host);
    if get(&c.env, "RIDE_MONITORING") != "enabled" {
        return Ok(());
    }
    c.owner = get(&job, "ownerId");
    let plan = get(&job, "planId");
    let token = uuid(&c)?;
    let interval = number(&get(&c.host, "interval"))?;
    let lease = iso(millis(&c.now()?)? + 300_000.)?;
    let claim = c
        .run(
            "UPDATE tracking_monitors SET lease_token = ?, lease_until = ?
        WHERE owner_id = ? AND plan_id = ? AND (lease_until IS NULL OR lease_until <= ?)",
            &params![&token, lease, &c.owner, &plan, c.iso()?],
        )
        .await?;
    if !changed(&claim) {
        return Ok(());
    }
    let monitor = Monitor {
        c,
        plan,
        token,
        interval,
    };
    let result = monitor.check().await;
    let c = &monitor.c;
    c.run("UPDATE tracking_monitors SET lease_token = NULL,lease_until = NULL,queued_until = NULL,next_due_at = ?
        WHERE owner_id = ? AND plan_id = ? AND lease_token = ?",
        &params![tick(&c.now()?,interval)?,&c.owner,&monitor.plan,&monitor.token]).await?;
    result
}

fn live(row: &Value, at: &Value) -> bool {
    get(row, "state") == "active" && get(row, "departure_at").gt(at)
}

impl Monitor {
    async fn held(&self) -> Result<bool> {
        let c = &self.c;
        let claim=c.first("SELECT 1 FROM tracking_monitors WHERE owner_id = ? AND plan_id = ? AND lease_token = ? AND lease_until > ?",
            &params![&c.owner,&self.plan,&self.token,c.iso()?]).await?;
        Ok(claim.is_truthy())
    }
    async fn paused(&self) -> Result<bool> {
        let c = &self.c;
        let pause = task!(c.host, "readPause", &c.db, &c.owner)?;
        Ok(call!(c.host, "activePause", pause, c.now()?)?.is_truthy())
    }
    async fn save(&self, state: &Value, revision: &Value, resume: bool) -> Result<bool> {
        let c = &self.c;
        Ok(changed(&c.run("UPDATE tracking_monitors SET state_json = ?, input_revision = ?, resume_pending = ?
            WHERE owner_id = ? AND plan_id = ? AND lease_token = ?",
            &params![json(state)?,revision,u8::from(resume),&c.owner,&self.plan,&self.token]).await?))
    }

    async fn cancel(&self) -> Result<()> {
        let c = &self.c;
        let args = params![&c.owner, &self.plan, &c.owner, &self.plan, &self.token];
        let statements=Array::of2(
            &c.statement("UPDATE push_deliveries SET status = 'cancelled' WHERE status = 'pending' AND notification_id IN
                (SELECT id FROM tracking_notifications WHERE owner_id = ? AND plan_id = ?)
                AND EXISTS (SELECT 1 FROM tracking_monitors WHERE owner_id = ? AND plan_id = ? AND lease_token = ?)",&args)?,
            &c.statement("UPDATE tracking_notifications SET status = 'superseded' WHERE owner_id = ? AND plan_id = ? AND status = 'pending'
                AND EXISTS (SELECT 1 FROM tracking_monitors WHERE owner_id = ? AND plan_id = ? AND lease_token = ?)",&args)?,
        );
        task!(c.db, "batch", statements)?;
        Ok(())
    }

    // Read all three revisions together, even while the forecasts are fresh.
    async fn revision(&self, baseline: &Value) -> Result {
        let c = &self.c;
        let mut args = vec![c.owner.clone()];
        let mut slots = String::new();
        let ids = get(&original(&get(baseline, "context")), "routeIds");
        if ids.is_truthy() {
            for id in array(&ids)?.iter() {
                if !slots.is_empty() {
                    slots.push(',')
                }
                slots.push('?');
                args.push(id);
            }
        }
        let statements=Array::of3(
            &c.statement("SELECT version FROM users WHERE id = ?",&params![&c.owner])?,
            &c.statement("SELECT revision FROM ride_history_revisions WHERE owner_id = ?",&params![&c.owner])?,
            &c.statement(&format!("SELECT id,version FROM routes WHERE owner_id = ? AND id IN ({slots}) ORDER BY id"),&args)?,
        );
        let results = array(&task!(c.db, "batch", statements)?)?;
        let rows = |i| get(&results.get(i), "results");
        let revisions = obj! {
            "user"=>null(get(&get(&rows(0),"0"),"version")),
            "history"=>coalesce(get(&get(&rows(1),"0"),"revision"),0.into()),
            "routes"=>rows(2),"algorithm"=>get(&c.host,"algorithm")
        };
        task!(c.host, "trackingDigest", revisions)
    }

    fn snapshot(&self, row: &Value) -> Result<(Value, Value)> {
        let c = &self.c;
        let latest = get(row, "latest_json");
        if !latest.is_truthy() {
            return Ok((Value::NULL, get(row, "created_at")));
        }
        let last = parse(c, latest)?;
        let fresh = get(&get(&last, "context"), "assessmentFreshUntil");
        if !fresh.is_truthy() {
            return Ok((Value::NULL, get(row, "created_at")));
        }
        let at = c.now()?;
        let due = number(&call!(c.host, "weatherDueAt", &last, &at)?)?;
        let stale = iso(js_sys::Date::new(&fresh).get_time().min(due))?;
        let current = if get(row, "refresh_result") == "assessed"
            && fresh.gt(&call!(at, "toISOString")?)
            && due > millis(&at)?
        {
            last
        } else {
            Value::NULL
        };
        Ok((current, stale))
    }

    async fn check(&self) -> Result<()> {
        let c = &self.c;
        let plan = &self.plan;
        let first = load(c, plan).await?;
        if !live(&first, &c.iso()?) {
            self.cancel().await?;
            c.run("DELETE FROM tracking_monitors WHERE owner_id = ? AND plan_id = ? AND lease_token = ?",
                &params![&c.owner,plan,&self.token]).await?;
            return Ok(());
        }
        let monitor=c.first("SELECT state_json,input_revision,resume_pending FROM tracking_monitors WHERE owner_id = ? AND plan_id = ?",
            &params![&c.owner,plan]).await?;
        if !monitor.is_truthy() {
            return Ok(());
        }
        let pause = task!(c.host, "readPause", &c.db, &c.owner)?;
        if call!(c.host, "activePause", &pause, c.now()?)?.is_truthy() {
            self.cancel().await?;
            c.run("UPDATE tracking_monitors SET resume_pending = 1 WHERE owner_id = ? AND plan_id = ? AND lease_token = ?",
                &params![&c.owner,plan,&self.token]).await?;
            return Ok(());
        }
        let state_json = get(&monitor, "state_json");
        let resumes = get(&pause, "resumesAt");
        let resume = get(&monitor, "resume_pending").is_truthy()
            || (!state_json.is_truthy()
                && resumes.is_truthy()
                && resumes.gt(&get(&first, "created_at")));
        let baseline = parse(c, get(&first, "baseline_json"))?;
        let mut state = if state_json.is_truthy() {
            parse(c, state_json)?
        } else {
            policy::initial(c.host.clone(), baseline.clone(), get(&first, "created_at")).await?
        };
        let revision = self.revision(&baseline).await?;
        let (latest, _) = self.snapshot(&first)?;
        let refresh_at = get(&get(&get(&latest, "context"), "weather"), "refreshAt");
        if !latest.is_truthy()
            || get(&monitor, "input_revision") != revision
            || !refresh_at.is_truthy()
            || refresh_at.le(&c.iso()?)
        {
            if !self.held().await? || self.paused().await? {
                return Ok(());
            }
            // Manual refresh may own the lease. Re-read its result below.
            let _ = refresh::run(c, plan).await;
        }
        let row = load(c, plan).await?;
        if !live(&row, &c.iso()?) || !self.held().await? || self.paused().await? {
            return Ok(());
        }
        let lease = get(&row, "lease_until");
        if revision != self.revision(&baseline).await?
            || (lease.is_truthy() && lease.gt(&c.iso()?))
            || get(&row, "refresh_reason") == "inputs_changed"
        {
            return Ok(());
        }
        let (current, stale) = self.snapshot(&row)?;
        let saved = if current.is_truthy() {
            &revision
        } else {
            &Value::NULL
        };
        let departure = get(&row, "departure_at");
        let zone = get(&row, "time_zone");
        if resume {
            // Resume quietly. Persist the marker until weather is available.
            let done = get(&state, "summaryDone").is_truthy()
                || call!(c.host, "summaryAt", departure, zone)?.le(&c.iso()?);
            if current.is_truthy() {
                let last = get(&state, "lastNotifiedAt");
                state = policy::initial(c.host.clone(), current.clone(), c.iso()?).await?;
                set(&state, "lastNotifiedAt", last);
            }
            set(&state, "summaryDone", done);
            self.cancel().await?;
            self.save(&state, saved, !current.is_truthy()).await?;
            return Ok(());
        }
        let alerts = call!(c.host, "readAlerts", get(&row, "alerts_json"))?;
        let input = obj! {
            "state"=>state,"current"=>&current,"triggers"=>get(&alerts,"triggers"),
            "at"=>c.iso()?,"departure"=>departure,"createdAt"=>get(&row,"created_at"),
            "timeZone"=>zone,"lastSuccessAt"=>get(&row,"last_success_at"),"staleSince"=>stale
        };
        let result = policy::decide(c.host.clone(), input).await?;
        let state = get(&result, "state");
        if !self.save(&state, saved, false).await? {
            return Ok(());
        }
        let decision = Decision {
            monitor: self,
            row,
            baseline,
            revision,
            current,
            state,
        };
        decision.deliver(get(&result, "alert")).await
    }
}

struct Decision<'a> {
    monitor: &'a Monitor,
    row: Value,
    baseline: Value,
    revision: Value,
    current: Value,
    state: Value,
}

mod delivery;
