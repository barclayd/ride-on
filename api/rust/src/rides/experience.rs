use super::*;

async fn weather(c: &Request, id: Value) -> Result {
    let row = c
        .first(
            "SELECT w.status, w.reason, w.evidence_json, w.experience_version
        FROM rides r LEFT JOIN ride_weather w ON w.owner_id=r.owner_id AND w.ride_id=r.id
        WHERE r.owner_id=? AND r.id=?",
            &[c.owner.clone(), id],
        )
        .await?;
    if !row.is_truthy() {
        return Err(missing(c));
    }
    let evidence = get(&row, "evidence_json");
    c.json(obj! {
        "status"=>coalesce(get(&row,"status"),"not-requested".into()),
        "reason"=>get(&row,"reason"),
        "experienceVersion"=>get(&row,"experience_version"),
        "evidence"=>if evidence.is_truthy(){call!(c.host,"rideEvidence",evidence)?}else{Value::NULL}
    })
}

async fn recommendation(c: &Request, id: Value) -> Result {
    let row=c.first("SELECT created_at,snapshot_json FROM recommendation_snapshots WHERE owner_id=? AND id=?",&[c.owner.clone(),id.clone()]).await?;
    if !row.is_truthy() {
        return Err(c.error(
            404,
            "RECOMMENDATION_NOT_FOUND",
            "The recommendation was not found.",
        ));
    }
    c.json(
        obj! {"id"=>id,"generatedAt"=>get(&row,"created_at"),"source"=>"server",
        "snapshot"=>JSON::parse(&string(&get(&row,"snapshot_json"))?)?},
    )
}

fn saved(c: &Request, row: &Value) -> Result {
    c.json(obj!{"ride"=>call!(c.host,"publicRide",row)?,"learningMode"=>"shadow","scoringApplied"=>false})
}

async fn update_experience(c: &Request, id: Value) -> Result {
    let input = c.body("rideExperience").await?;
    let row = get_ride(c, &id).await?;
    if !row.is_truthy() {
        return Err(missing(c));
    }
    let now = c.now()?;
    let stored = get(&row, "experience_json");
    let (previous, preferences) = if stored.is_truthy() {
        (call!(c.host, "rideExperience", stored)?, Value::UNDEFINED)
    } else {
        let user = task!(get(&c.host, "users"), "get", &c.owner)?;
        (Value::NULL, get(&get(&user, "settings"), "preferences"))
    };
    let experience = call!(
        c.host,
        "resolveExperience",
        &input,
        &row,
        &now,
        &previous,
        preferences
    )?;
    let expected = get(&input, "expectedVersion");
    let ride_version = get(&input, "expectedRideVersion");
    // A retried identical PUT must not create a second learning event.
    if get(&row, "version") == ride_version
        && get(&row, "experience_version") == number(&expected)? + 1.
        && JSON::stringify(&null(get(&previous, "timing")))?
            == JSON::stringify(&get(&experience, "timing"))?
        && JSON::stringify(&null(get(&previous, "feedback")))?
            == JSON::stringify(&get(&experience, "feedback"))?
    {
        return saved(c, &row);
    }
    let json = if get(&input, "feedback").is_null() && get(&input, "timing").is_null() {
        Value::NULL
    } else {
        JSON::stringify(&experience)?.into()
    };
    let updated = c
        .first(
            "UPDATE rides SET experience_json=?, experience_version=experience_version+1
        WHERE owner_id=? AND id=? AND version=? AND experience_version=? RETURNING id",
            &[json, c.owner.clone(), id.clone(), ride_version, expected],
        )
        .await?;
    if !updated.is_truthy() {
        return Err(c.error(
            409,
            "EXPERIENCE_VERSION_CONFLICT",
            "This ride or its feedback changed on another device. Refresh and try again.",
        ));
    }
    call!(c.host, "enrichRide", &c.owner, &id, now)?;
    let fresh = get_ride(c, &id).await?;
    if !fresh.is_truthy() {
        return Err(c.error(404, "RIDE_NOT_FOUND", "The ride was removed."));
    }
    saved(c, &fresh)
}

async fn update_learning(c: &Request) -> Result<()> {
    let input = c.body("learning").await?;
    let version = get(&input, "expectedVersion");
    let enabled = Value::from(i32::from(get(&input, "enabled").is_truthy()));
    let reset = get(&input, "reset").is_truthy();
    let at = if reset { c.iso()? } else { "".into() };
    let updated = if version == 0 {
        c.first(
            "INSERT INTO ride_learning_settings(owner_id,enabled,reset_at,version)
            VALUES(?,?,?,1) ON CONFLICT(owner_id) DO NOTHING RETURNING version",
            &[c.owner.clone(), enabled, at],
        )
        .await?
    } else {
        c.first("UPDATE ride_learning_settings SET enabled=?,reset_at=CASE WHEN ? THEN ? ELSE reset_at END,
            version=version+1 WHERE owner_id=? AND version=? RETURNING version",
            &[enabled,i32::from(reset).into(),at,c.owner.clone(),version]).await?
    };
    if !updated.is_truthy() {
        return Err(c.error(
            409,
            "LEARNING_VERSION_CONFLICT",
            "Tailored Rides changed on another device. Refresh and try again.",
        ));
    }
    Ok(())
}

pub(super) async fn handle(c: &Request, op: Operation) -> Result {
    match op {
        GetRidesIdWeather => weather(c, c.id()?).await,
        GetRecommendationsId => recommendation(c, c.id()?).await,
        PutRidesIdExperience => update_experience(c, c.id()?).await,
        GetUsersMeLearning | PatchUsersMeLearning => {
            if op == PatchUsersMeLearning {
                update_learning(c).await?
            }
            learning::read(c).await
        }
        _ => Err(c.missing()),
    }
}
