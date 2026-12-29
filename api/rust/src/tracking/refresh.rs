//! Manual and automatic refreshes use the same guarded publication. A
//! concurrent route, profile, history, or lifecycle edit invalidates the lease.
use super::*;

struct Refresh<'a> {
    c: &'a Request,
    id: &'a Value,
    token: Value,
    started: Value,
    versions: Vec<Value>,
    finish: Value,
}

impl Refresh<'_> {
    async fn release(&self, reason: &str) -> Result {
        self.c.run("UPDATE tracked_rides SET lease_token = NULL, lease_until = NULL, refresh_result = 'unavailable',
            refresh_reason = ? WHERE owner_id = ? AND id = ? AND lease_token = ? AND state = 'active'",
            &params![reason,&self.c.owner,self.id,&self.token]).await
    }

    async fn publish(&self, snapshot: Value, reason: &str) -> Result<()> {
        let c = self.c;
        let owner = &c.owner;
        let now = &c.iso()?;
        let mut guard = String::from(
            "owner_id = ? AND id = ? AND state = 'active' AND departure_at > ? AND lease_token = ?
            AND (SELECT version FROM users WHERE id = ?) IS ?
            AND COALESCE((SELECT revision FROM ride_history_revisions WHERE owner_id = ?),0) = ?",
        );
        for _ in self.versions[4..].chunks_exact(3) {
            guard.push_str(" AND (SELECT version FROM routes WHERE owner_id = ? AND id = ?) IS ?");
        }
        let statement = |sql: &str, mut args: Vec<Value>| {
            args.extend(params![owner, self.id, now, &self.token]);
            args.extend_from_slice(&self.versions);
            c.statement(sql, &args)
        };
        let statements = Array::new();
        let (hash, finish, status, reason) = if snapshot.is_truthy() {
            let data = call!(c.host, "boundedJson", &snapshot, 1_000_000)?;
            let pick = get(&snapshot, "pick");
            let candidate = get(&pick, "candidate");
            let finish = coalesce(get(&candidate, "finishAt"), self.finish.clone());
            // Match existing evidence hashes exactly. The stored JSON retains
            // the original check time and score history.
            let evidence = obj! {
                "context"=>extend(&get(&snapshot,"context"),&obj!{"generatedAt"=>Value::NULL}),
                "pick"=>extend(&pick,&obj!{"candidate"=>extend(&candidate,&obj!{"previous"=>Value::NULL})})
            };
            let hash = task!(c.host, "trackingDigest", evidence)?;
            statements.push(&statement(
                &format!(
                    "INSERT INTO tracking_assessments SELECT ?,?,?,?,?,?
                WHERE EXISTS (SELECT 1 FROM tracked_rides WHERE {guard}) ON CONFLICT DO NOTHING"
                ),
                vec![
                    owner.clone(),
                    self.id.clone(),
                    uuid(c)?,
                    now.clone(),
                    hash.clone(),
                    data,
                ],
            )?);
            (hash, finish, "assessed", Value::NULL)
        } else {
            (
                Value::NULL,
                self.finish.clone(),
                "unavailable",
                reason.into(),
            )
        };
        statements.push(&statement(&format!("UPDATE tracked_rides SET
            latest_id = CASE WHEN ? IS NULL THEN latest_id ELSE (SELECT id FROM tracking_assessments WHERE owner_id = ? AND plan_id = ? AND evidence_hash = ?) END,
            finish_at = COALESCE(?,finish_at), last_success_at = CASE WHEN ? IS NULL THEN last_success_at ELSE ? END,
            refresh_result = ?, refresh_reason = ?, lease_token = NULL, lease_until = NULL, version = version + 1 WHERE {guard}"),
            params![&hash,owner,self.id,&hash,finish,hash,now,status,reason].into())?);
        let results = array(&task!(c.db, "batch", statements)?)?;
        if !changed(&results.pop()) {
            self.release("inputs_changed").await?;
        }
        Ok(())
    }

    async fn evaluate(&mut self, row: &Value) -> Result<()> {
        let c = self.c;
        let owner = &c.owner;
        let baseline = parse(c, get(row, "baseline_json"))?;
        let context = get(&baseline, "context");
        let ids = array(&get(&original(&context), "routeIds"))?;
        let store = get(&c.host, "routes");
        let mut pending = Vec::with_capacity(ids.length() as usize + 2);
        pending.push(call!(get(&c.host, "users"), "get", owner)?);
        pending.push(call!(
            c.statement(
                "SELECT revision FROM ride_history_revisions WHERE owner_id = ?",
                &params![owner]
            )?,
            "first"
        )?);
        for id in ids.iter() {
            pending.push(call!(store, "get", owner, id)?);
        }
        let loaded = all(&pending).await?;
        let user = loaded.get(0);
        let settings = coalesce(get(&user, "settings"), get(&c.host, "trackingDefaults"));
        let riding = get(&settings, "riding");
        let route_id = get(row, "route_id");
        let departure = get(row, "departure_at");
        self.versions.extend(params![
            owner,
            null(get(&user, "version")),
            owner,
            coalesce(get(&loaded.get(1), "revision"), 0.into())
        ]);
        let records = Array::new();
        let routes = Array::new();
        let mut current = Value::NULL;
        for index in 0..ids.length() {
            let record = loaded.get(index + 2);
            self.versions.extend(params![
                owner,
                ids.get(index),
                null(get(&record, "version"))
            ]);
            if !record.is_truthy() {
                continue;
            }
            let route = get(&record, "route");
            records.push(&record);
            routes.push(&route);
            if get(&route, "id") == route_id {
                current = route;
            }
        }
        if current.is_truthy() {
            let speed = number(&get(&riding, "averageSpeedKph"))? / 3.6;
            let duration = number(&get(&current, "distanceM"))? / speed * 1000.;
            let finish = js_sys::Date::new(&departure).get_time() + duration;
            self.finish = iso(finish)?;
        }
        let resolve = |input: &Value| {
            let window = get(&get(input, "riding"), "window");
            let data = extend(
                &settings,
                &obj! {
                    "routeIds"=>&ids,"date"=>get(input,"date"),"timeZone"=>get(row,"time_zone"),
                    "riding"=>extend(&riding,&obj!{"window"=>window})
                },
            );
            call!(c.host, "trackingInput", data)
        };
        let inputs = Array::new();
        let date = get(&get(&get(&baseline, "pick"), "candidate"), "date");
        let exact = get(&context, "pinnedInput");
        let mut pinned = Value::NULL;
        for input in array(&get(&context, "inputs"))?.iter() {
            let input = resolve(&input)?;
            inputs.push(&input);
            if !pinned.is_truthy() && get(&input, "date") == date {
                pinned = input
            }
        }
        if exact.is_truthy() {
            pinned = resolve(&exact)?;
        }
        if !pinned.is_truthy() {
            return Err("Missing accepted date.".into());
        }
        if !current.is_truthy() {
            return self.publish(Value::NULL, "route_unavailable").await;
        }
        let selection = obj! {"routeId"=>&route_id,"departureAt"=>departure,"input"=>&pinned};
        let shared = task!(
            c.host,
            "trackingComparisons",
            owner,
            &self.started,
            routes,
            &inputs,
            selection
        )?;
        let evaluated = get(&shared, "pinned");
        let best = get(&get(&get(&evaluated, "rankings"), "0"), "best");
        if !best.is_truthy() {
            let rejected = get(&get(&evaluated, "unranked"), "0");
            let reason = if get(&rejected, "status") == "no_feasible_departure" {
                "pinned_departure_no_longer_fits"
            } else if rejected.is_truthy()
                && call!(get(&rejected, "issues"), "includes", "missing-elevation")?.is_truthy()
            {
                "missing_elevation"
            } else {
                "forecast_unavailable"
            };
            return self.publish(Value::NULL, reason).await;
        }
        let result = call!(c.host, "trackingDays", &shared, settings)?;
        let at = call!(self.started, "toISOString")?;
        let updated = call!(
            c.host,
            "trackingContext",
            &shared,
            inputs,
            &records,
            at,
            result
        )?;
        if exact.is_truthy() {
            set(&updated, "pinnedInput", pinned);
        }
        set(
            &updated,
            "assessmentFreshUntil",
            get(&shared, "pinnedRefreshAt"),
        );
        if records.length() != ids.length() {
            set(&updated, "coverageComplete", false);
        }
        self.publish(
            obj! {"context"=>updated,"pick"=>obj!{"routeId"=>route_id,"candidate"=>best}},
            "",
        )
        .await
    }
}

pub(super) async fn run(c: &Request, id: &Value) -> Result {
    let started = c.now()?;
    let at = &call!(started, "toISOString")?;
    let row=c.first("SELECT state,departure_at,finish_at,route_id,time_zone,baseline_json FROM tracked_rides WHERE owner_id = ? AND id = ?",
        &params![&c.owner,id]).await?;
    if !row.is_truthy() {
        return Err(missing(c));
    }
    if !active(&row, at) {
        return Err(inactive(c));
    }
    if get(&row, "departure_at").le(at) {
        return Err(c.error(
            409,
            "REFRESH_CLOSED",
            "Forecast refresh closes at the accepted departure.",
        ));
    }
    let token = uuid(c)?;
    let until = iso(number(&call!(started, "getTime")?)? + 60_000.)?;
    let claimed=c.run("UPDATE tracked_rides SET lease_token = ?, lease_until = ?, last_attempt_at = ?, refresh_result = 'checking', refresh_reason = NULL
        WHERE owner_id = ? AND id = ? AND state = 'active' AND departure_at > ? AND (lease_until IS NULL OR lease_until <= ?)",
        &params![&token,until,at,&c.owner,id,at,at]).await?;
    if !changed(&claimed) {
        let error = c.error(
            409,
            "REFRESH_IN_PROGRESS",
            "A refresh is already running or the plan changed. Retry shortly.",
        );
        set(&error, "headers", obj! {"Retry-After"=>"5"});
        return Err(error);
    }
    let mut refresh = Refresh {
        c,
        id,
        token,
        started,
        versions: Vec::new(),
        finish: Value::NULL,
    };
    if refresh.evaluate(&row).await.is_err() {
        if refresh.versions.is_empty() {
            refresh.release("refresh_failed").await?;
        } else {
            refresh.publish(Value::NULL, "refresh_failed").await?;
        }
    }
    require(c, id).await
}
