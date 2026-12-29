use super::*;

fn enabled(c: &Request) -> bool {
    get(&c.env, "RIDE_MONITORING") == "enabled"
}

pub(super) fn capabilities(c: &Request) -> Result {
    let auto = enabled(c);
    let settings = if auto {
        call!(c.host, "pushSettings")?
    } else {
        Value::NULL
    };
    let apns = get(&settings, "sandbox").is_truthy() || get(&settings, "production").is_truthy();
    Ok(obj! {
        "notificationTransports"=>obj!{"apns"=>apns,"webPush"=>get(&settings,"publicKey").is_truthy()},
        "maximumActiveRides"=>1,"alertTriggers"=>true,"fixedDeparture"=>true,"alertEdits"=>true,
        "finalForecastLocalTime"=>get(&c.host,"finalForecastLocalTime"),
        "manualRefresh"=>true,"automaticChecks"=>auto,"notifications"=>apns
    })
}

const PUBLIC: &str =
    "id,environment,topic,platform,transport,scope,ride_alerts,final_forecast,sound";

fn device(row: &Value) -> Value {
    obj! {
        "id"=>get(row,"id"),"environment"=>get(row,"environment"),"topic"=>get(row,"topic"),
        "platform"=>get(row,"platform"),"transport"=>get(row,"transport"),"scope"=>get(row,"scope"),
        "registeredAt"=>get(row,"registeredAt"),
        "alerts"=>obj!{
            "rideAlerts"=>get(row,"ride_alerts")!=0,
            "finalForecast"=>get(row,"final_forecast")!=0,
            "sound"=>get(row,"sound")!=0
        }
    }
}

fn response(c: &Request, row: Value) -> Result {
    if !row.is_truthy() {
        return Err(c.error(404, "DEVICE_NOT_FOUND", "Device not found."));
    }
    let settings = call!(c.host, "pushSettings")?;
    let key = if get(&row, "transport") == "web_push" {
        "publicKey"
    } else if get(&row, "environment") == "sandbox" {
        "sandbox"
    } else {
        "production"
    };
    c.json(obj! {"device"=>device(&row),"deliveryConfigured"=>get(&settings,key).is_truthy()})
}

fn switches(alerts: &Value) -> [u8; 3] {
    ["rideAlerts", "finalForecast", "sound"]
        .map(|key| u8::from(get(alerts, key).as_bool().unwrap_or(true)))
}

async fn register(c: &Request, id: &Value) -> Result {
    let parsed = c.body("registerDevice").await?;
    let subscription = get(&parsed, "subscription");
    let (token, environment, topic, transport, data, scope) = if subscription.is_truthy() {
        let key = get(&get(&subscription, "keys"), "p256dh");
        task!(c.host, "validatePushKey", key)
            .map_err(|_| c.error(400, "INVALID_SUBSCRIPTION", "Invalid push encryption key."))?;
        let expires = get(&subscription, "expirationTime");
        if !expires.is_null() && expires.le(&call!(c.now()?, "getTime")?) {
            return Err(c.error(
                400,
                "INVALID_SUBSCRIPTION",
                "The push subscription has expired.",
            ));
        }
        (
            get(&subscription, "endpoint"),
            "production".into(),
            "web-push".into(),
            "web_push",
            json(&subscription)?,
            "tracked_rides".into(),
        )
    } else {
        (
            get(&parsed, "token"),
            get(&parsed, "environment"),
            get(&parsed, "topic"),
            "apns",
            Value::NULL,
            get(&parsed, "scope"),
        )
    };
    let alerts = get(&parsed, "alerts");
    let [ride, forecast, sound] = switches(&alerts);
    let update = u8::from(alerts.is_truthy());
    let owner = &c.owner;
    let result=c.run("INSERT INTO push_devices(id,owner_id,token,environment,topic,platform,registered_at,transport,subscription_json,scope,ride_alerts,final_forecast,sound)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE
      NOT EXISTS (SELECT 1 FROM push_devices WHERE id = ? AND owner_id <> ?)
      AND NOT EXISTS (SELECT 1 FROM push_devices WHERE environment = ? AND topic = ? AND token = ? AND id <> ?)
      AND ((SELECT COUNT(*) FROM push_devices WHERE owner_id = ?) < 20 OR EXISTS (SELECT 1 FROM push_devices WHERE id = ? AND owner_id = ?))
      ON CONFLICT(id) DO UPDATE SET token = excluded.token, environment = excluded.environment, topic = excluded.topic,
      platform = excluded.platform, registered_at = excluded.registered_at, transport = excluded.transport, subscription_json = excluded.subscription_json, scope = excluded.scope,
      ride_alerts = CASE WHEN ? THEN excluded.ride_alerts ELSE push_devices.ride_alerts END,
      final_forecast = CASE WHEN ? THEN excluded.final_forecast ELSE push_devices.final_forecast END,
      sound = CASE WHEN ? THEN excluded.sound ELSE push_devices.sound END,
      version = push_devices.version + CASE WHEN push_devices.token <> excluded.token OR push_devices.environment <> excluded.environment OR push_devices.topic <> excluded.topic OR push_devices.transport <> excluded.transport OR push_devices.scope <> excluded.scope OR COALESCE(push_devices.subscription_json,'') <> COALESCE(excluded.subscription_json,'') THEN 1 ELSE 0 END
      WHERE push_devices.owner_id = excluded.owner_id",
      &params![id,owner,&token,&environment,&topic,get(&parsed,"platform"),c.iso()?,transport,data,scope,ride,forecast,sound,
               id,owner,environment,topic,token,id,owner,id,owner,update,update,update]).await?;
    if !changed(&result) {
        return Err(c.error(409,"DEVICE_REGISTRATION_CONFLICT","Unregister the previous installation or remove an unused device before registering this device."));
    }
    // A stale delivery must never be sent to a new installation.
    c.run(
        "UPDATE push_deliveries SET status = 'cancelled' WHERE device_id = ? AND status = 'pending'
      AND device_version <> (SELECT version FROM push_devices WHERE id = ?)",
        &params![id, id],
    )
    .await?;
    let row = c
        .first(
            &format!("SELECT {PUBLIC} FROM push_devices WHERE id = ? AND owner_id = ?"),
            &params![id, owner],
        )
        .await?;
    response(c, row)
}

pub(super) async fn handle(c: &Request, op: Operation) -> Result {
    let owner = &c.owner;
    match op {
        GetPushDevicesConfig => {
            let settings = call!(c.host, "pushSettings")?;
            let public_key = get(&settings, "publicKey");
            c.json(obj!{
                "webPush"=>obj!{"publicKey"=>&public_key,"configured"=>public_key.is_truthy()},
                "apns"=>obj!{"sandbox"=>get(&settings,"sandbox"),"production"=>get(&settings,"production")},
                "automaticChecks"=>enabled(c),"deviceAlerts"=>true
            })
        }
        GetPushDevices => {
            let rows=c.rows(&format!("SELECT {PUBLIC},registered_at AS registeredAt FROM push_devices WHERE owner_id = ? ORDER BY id LIMIT 20"),&params![owner]).await?;
            let devices = rows.iter().map(|r| device(&r)).collect::<Array>();
            c.json(obj! {"devices"=>devices,"capabilities"=>capabilities(c)?})
        }
        PutPushDevicesId => register(c, &c.id()?).await,
        PatchPushDevicesId => {
            let id = c.id()?;
            let [ride, forecast, sound] =
                switches(&get(&c.body("deviceSettings").await?, "alerts"));
            let row = c
                .first(
                    &format!(
                        "UPDATE push_devices SET ride_alerts = ?,final_forecast = ?,sound = ?
               WHERE id = ? AND owner_id = ? AND transport = 'apns' RETURNING {PUBLIC}"
                    ),
                    &params![ride, forecast, sound, id, owner],
                )
                .await?;
            response(c, row)
        }
        DeletePushDevicesId => {
            let id = c.id()?;
            let statements=Array::of2(
                &c.statement("UPDATE push_deliveries SET status = 'cancelled' WHERE device_id = ? AND status = 'pending' AND EXISTS (SELECT 1 FROM push_devices WHERE id = ? AND owner_id = ?)",&params![&id,&id,owner])?,
                &c.statement("DELETE FROM push_devices WHERE id = ? AND owner_id = ?",&params![id,owner])?,
            );
            task!(c.db, "batch", statements)?;
            c.empty(204)
        }
        _ => Err(c.missing()),
    }
}
