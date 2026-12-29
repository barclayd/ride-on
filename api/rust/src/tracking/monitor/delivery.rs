use super::*;

fn matches_assessment(event: &Value, current: &Value, row: &Value) -> bool {
    let assessment = get(event, "assessment_id");
    if assessment.is_truthy() {
        current.is_truthy() && assessment == get(row, "latest_id")
    } else {
        !current.is_truthy()
    }
}

impl Decision<'_> {
    async fn devices(&self) -> Result<Array> {
        let c = &self.monitor.c;
        c.rows("SELECT id,version,transport,ride_alerts,final_forecast FROM push_devices WHERE owner_id = ? ORDER BY id LIMIT 20",
            &params![&c.owner]).await
    }

    fn allowed(&self, device: &Value, alert: &Value) -> Result<bool> {
        Ok(call!(
            self.monitor.c.host,
            "allowsDeviceAlert",
            device,
            get(alert, "reasons")
        )?
        .is_truthy())
    }

    fn all_off(&self, devices: &Array, alert: &Value) -> Result<bool> {
        for device in devices.iter() {
            if self.allowed(&device, alert)? {
                return Ok(false);
            }
        }
        Ok(devices.length() > 0)
    }

    async fn quiet(&self, alert: &Value) -> Result<()> {
        // Advance the reference before cancellation so a retry cannot replay
        // an opted-out alert. It is never recorded as a provider acceptance.
        let m = self.monitor;
        let state = policy::accept(&self.state, alert, &m.c.iso()?)?;
        let revision = if self.current.is_truthy() {
            &self.revision
        } else {
            &Value::NULL
        };
        m.save(&state, revision, false).await?;
        m.cancel().await
    }

    async fn create_event(&self, devices: &Array, alert: &Value, decision: Value) -> Result {
        let m = self.monitor;
        let c = &m.c;
        let owner = &c.owner;
        let plan = &m.plan;
        let id = &uuid(c)?;
        let departure = get(&self.row, "departure_at");
        let context = get(&self.current, "context");
        let until = if self.current.is_truthy() {
            coalesce(get(&context, "assessmentFreshUntil"), departure.clone())
        } else {
            iso(millis(&c.now()?)? + m.interval)?
        };
        let expires = if until.lt(&departure) {
            &until
        } else {
            &departure
        };
        let routes = array(&get(&get(&self.baseline, "context"), "routes"))?;
        let route_id = get(&self.row, "route_id");
        let route = routes
            .iter()
            .find(|r| get(r, "id") == route_id)
            .unwrap_or(Value::NULL);
        let units = get(&original(&context), "units");
        let ride = obj! {
            "id"=>plan,"routeName"=>coalesce(get(&route,"name"),"Your ride".into()),
            "departureAt"=>&departure,"timeZone"=>get(&self.row,"time_zone"),
            "temperatureUnit"=>coalesce(get(&units,"temperature"),"C".into())
        };
        let payload = call!(c.host, "pushPayload", alert, ride, id)?;
        let assessment = if self.current.is_truthy() {
            get(&self.row, "latest_id")
        } else {
            Value::NULL
        };
        let statements=Array::of1(&c.statement("INSERT INTO tracking_notifications(id,owner_id,plan_id,created_at,expires_at,assessment_id,input_revision,decision_json,payload_json)
            SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM tracking_monitors WHERE owner_id = ? AND plan_id = ? AND lease_token = ?)
            AND EXISTS (SELECT 1 FROM tracked_rides WHERE owner_id = ? AND id = ? AND state = 'active' AND departure_at > ?)",
            &params![id,owner,plan,c.iso()?,expires,assessment,&self.revision,decision,payload,owner,plan,&m.token,owner,plan,c.iso()?])?);
        for device in devices.iter() {
            statements.push(&c.statement("INSERT INTO push_deliveries(notification_id,device_id,device_version,apns_id,next_attempt_at)
                SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM tracking_notifications WHERE id = ?)",
                &params![id,get(&device,"id"),get(&device,"version"),uuid(c)?,c.iso()?,id])?);
        }
        task!(c.db, "batch", statements)?;
        c.first(
            "SELECT * FROM tracking_notifications WHERE id = ?",
            &params![id],
        )
        .await
    }

    async fn event(&self, alert: Value) -> Result {
        let m = self.monitor;
        let c = &m.c;
        let mut event=c.first("SELECT n.* FROM tracking_notifications n WHERE owner_id = ? AND plan_id = ?
            AND status IN ('pending','accepted','failed') ORDER BY created_at DESC,rowid DESC LIMIT 1",
            &params![&c.owner,&m.plan]).await?;
        if event.is_truthy()
            && (get(&event, "input_revision") != self.revision
                || get(&event, "expires_at").le(&c.iso()?)
                || !matches_assessment(&event, &self.current, &self.row))
        {
            m.cancel().await?;
            event = Value::NULL;
        }
        if alert.is_truthy() {
            let devices = self.devices().await?;
            if self.all_off(&devices, &alert)? {
                self.quiet(&alert).await?;
                return Ok(Value::NULL);
            }
            let decision = json(&alert)?;
            if !event.is_truthy() || get(&event, "decision_json") != decision {
                m.cancel().await?;
                if devices.length() == 0 {
                    return Ok(Value::NULL);
                }
                return self.create_event(&devices, &alert, decision).await;
            }
        } else if event.is_truthy() && !get(&event, "accepted_at").is_truthy() {
            m.cancel().await?;
            return Ok(Value::NULL);
        }
        Ok(event)
    }

    async fn still_valid(&self, event: &Value) -> Result<bool> {
        let m = self.monitor;
        let c = &m.c;
        let row = load(c, &m.plan).await?;
        if !m.held().await?
            || m.paused().await?
            || !live(&row, &c.iso()?)
            || get(&row, "alerts_json") != get(&self.row, "alerts_json")
            || get(event, "expires_at").le(&c.iso()?)
            || self.revision != m.revision(&self.baseline).await?
        {
            return Ok(false);
        }
        let (current, _) = m.snapshot(&row)?;
        Ok(matches_assessment(event, &current, &row))
    }

    async fn send(&mut self, event: &Value, alert: &Value, attempt: &Value) -> Result<()> {
        let m = self.monitor;
        let c = &m.c;
        let device_id = get(attempt, "device_id");
        let version = get(attempt, "device_version");
        let id = get(event, "id");
        // Alert switches don't increment registration versions. Re-read them
        // for every installation, including during retry backoff.
        let device = c
            .first(
                "SELECT * FROM push_devices WHERE id = ? AND owner_id = ? AND version = ?",
                &params![&device_id, &c.owner, &version],
            )
            .await?;
        if !device.is_truthy() {
            return Ok(());
        }
        if !self.allowed(&device, alert)? {
            c.run("UPDATE push_deliveries SET status = 'cancelled',reason = 'device_alerts_disabled'
                WHERE notification_id = ? AND device_id = ? AND device_version = ? AND status = 'pending'",
                &params![id,device_id,version]).await?;
            return Ok(());
        }
        if get(attempt, "next_attempt_at").gt(&c.iso()?) {
            return Ok(());
        }
        let input = obj! {
            "id"=>get(attempt,"apns_id"),"planId"=>&m.plan,"expiresAt"=>get(event,"expires_at"),
            "payload"=>call!(c.host,"devicePayload",&device,get(event,"payload_json"))?
        };
        let sent = task!(c.host, "sendPush", &c.env, device, input, c.now()?)?;
        let at = c.iso()?;
        let attempts = number(&get(attempt, "attempts"))? as u32;
        let delay = (m.interval * f64::from(1 << attempts.min(4))).min(3_600_000.);
        let next = iso(millis(&c.now()?)? + delay)?;
        let result = get(&sent, "status");
        let accepted = result == "accepted";
        let status = if accepted {
            "accepted"
        } else if result == "retry" {
            "pending"
        } else {
            "rejected"
        };
        let accepted_at = if accepted { &at } else { &Value::NULL };
        let statements=Array::of1(&c.statement("UPDATE push_deliveries SET status = ?,attempts = ?,next_attempt_at = ?,accepted_at = ?,reason = ?
            WHERE notification_id = ? AND device_id = ? AND device_version = ? AND status = 'pending'",
            &params![status,attempts+1,next,accepted_at,get(&sent,"reason"),&id,&device_id,&version])?);
        // Advance the reference exactly once, together with the acceptance.
        let first = accepted && !get(event, "accepted_at").is_truthy();
        let mut state = Value::NULL;
        if first {
            state = policy::accept(&self.state, alert, &at)?;
            statements.push(&c.statement("UPDATE tracking_notifications SET status = 'accepted', accepted_at = ? WHERE id = ? AND status = 'pending'
                AND EXISTS (SELECT 1 FROM push_deliveries WHERE notification_id = ? AND device_id = ? AND device_version = ? AND status = 'accepted' AND accepted_at = ?)",
                &params![&at,&id,&id,&device_id,&version,&at])?);
            statements.push(&c.statement("UPDATE tracking_monitors SET state_json = ? WHERE owner_id = ? AND plan_id = ? AND lease_token = ?
                AND EXISTS (SELECT 1 FROM tracking_notifications WHERE id = ? AND status = 'accepted' AND accepted_at = ?)",
                &params![json(&state)?,&c.owner,&m.plan,&m.token,&id,&at])?);
        }
        if result == "invalid_device" {
            let invalidated = get(&sent, "invalidatedAt");
            let cutoff = if invalidated.is_undefined() {
                at.clone()
            } else {
                iso(number(&invalidated)?)?
            };
            statements.push(&c.statement("DELETE FROM push_devices WHERE id = ? AND owner_id = ? AND version = ? AND registered_at <= ?",
                &params![device_id,&c.owner,version,cutoff])?);
        }
        let persisted = task!(c.db, "batch", statements)?;
        if first && changed(&get(&persisted, "0")) {
            self.state = state;
            set(event, "accepted_at", at);
        }
        Ok(())
    }

    pub(super) async fn deliver(mut self, alert: Value) -> Result<()> {
        let event = self.event(alert).await?;
        if !event.is_truthy() {
            return Ok(());
        }
        let c = &self.monitor.c;
        let id = get(&event, "id");
        let alert = parse(c, get(&event, "decision_json"))?;
        let attempts=c.rows("SELECT d.device_id,d.device_version,d.apns_id,d.attempts,d.next_attempt_at
            FROM push_deliveries d JOIN push_devices p ON p.id = d.device_id
            WHERE d.notification_id = ? AND d.status = 'pending' AND p.owner_id = ? AND p.version = d.device_version LIMIT 20",
            &params![&id,&c.owner]).await?;
        for attempt in attempts.iter() {
            if !self.still_valid(&event).await? {
                return Ok(());
            }
            self.send(&event, &alert, &attempt).await?;
        }
        if !get(&event, "accepted_at").is_truthy()
            && self.all_off(&self.devices().await?, &alert)?
        {
            return self.quiet(&alert).await;
        }
        c.run("UPDATE tracking_notifications SET status = 'failed' WHERE id = ? AND status = 'pending'
            AND NOT EXISTS (SELECT 1 FROM push_deliveries WHERE notification_id = ? AND status = 'pending')",
            &params![&id,&id]).await?;
        Ok(())
    }
}
