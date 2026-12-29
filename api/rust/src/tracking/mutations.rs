use super::*;

fn conflict(c: &Request) -> Value {
    c.error(
        409,
        "TRACKING_VERSION_CONFLICT",
        "Reload the current tracked ride and tracking version before retrying.",
    )
}

fn expire(c: &Request, now: &Value) -> Result {
    c.statement("UPDATE tracked_rides
        SET state = 'inactive', ended_at = finish_at, ended_reason = 'expired', version = version + 1, lease_token = NULL, lease_until = NULL
        WHERE owner_id = ? AND state = 'active' AND finish_at <= ?",&params![&c.owner,now])
}

async fn editable(c: &Request, id: &Value, now: &Value) -> Result {
    let row = require(c, id).await?;
    if !active(&row, now) || get(&row, "departure_at").le(now) {
        return Err(inactive(c));
    }
    Ok(row)
}

pub(super) async fn edit(c: &Request) -> Result {
    let id = &c.id()?;
    let input = c.body("editTracking").await?;
    let owner = &c.owner;
    let at = &c.iso()?;
    let alerts = json(&get(&input, "alerts"))?;
    let matches = |row: &Value| -> Result<bool> {
        Ok(json(&call!(c.host, "readAlerts", get(row, "alerts_json"))?)? == alerts)
    };
    let mut row = editable(c, id, at).await?;
    if !matches(&row)? {
        let token = &uuid(c)?;
        let statements=Array::of3(
            &c.statement("UPDATE tracking_accounts SET mutation_token = ?
                WHERE owner_id = ? AND active_id = ? AND version = ?
                AND EXISTS (SELECT 1 FROM tracked_rides WHERE owner_id = ? AND id = ? AND state = 'active' AND departure_at > ? AND finish_at > ?)",
                &params![token,owner,id,get(&input,"expectedTrackingVersion"),owner,id,at,at])?,
            &c.statement("UPDATE tracked_rides SET alerts_json = ?,version = version + 1
                WHERE owner_id = ? AND id = ? AND EXISTS (SELECT 1 FROM tracking_accounts WHERE owner_id = ? AND active_id = ? AND mutation_token = ?)",
                &params![&alerts,owner,id,owner,id,token])?,
            &c.statement("UPDATE tracking_accounts SET version = version + 1,mutation_token = NULL
                WHERE owner_id = ? AND active_id = ? AND mutation_token = ?",&params![owner,id,token])?,
        );
        let result = task!(c.db, "batch", statements)?;
        row = editable(c, id, at).await?;
        if !changed(&get(&result, "1")) && !matches(&row)? {
            return Err(conflict(c));
        }
    }
    detail(c, &row, at, obj! {}, 200).await
}

pub(super) async fn stop(c: &Request) -> Result {
    let id = &c.id()?;
    let permanent = get(&c.query("stopTracking")?, "permanent") == "true";
    let now = &c.iso()?;
    let statement = if permanent {
        c.statement(
            "DELETE FROM tracked_rides WHERE owner_id = ? AND id = ? AND state = 'inactive'",
            &params![&c.owner, id],
        )?
    } else {
        c.statement("UPDATE tracked_rides SET state = 'inactive', ended_at = ?, ended_reason = 'stopped', version = version + 1,
            lease_token = NULL, lease_until = NULL WHERE owner_id = ? AND id = ? AND state = 'active'",&params![now,&c.owner,id])?
    };
    task!(c.db, "batch", Array::of2(&expire(c, now)?, &statement))?;
    if permanent && exists(c, id).await? {
        return Err(c.error(
            409,
            "TRACKING_ACTIVE",
            "Stop tracking before permanently erasing this plan.",
        ));
    }
    c.empty(204)
}

async fn action(c: &Request, key: &Value) -> Result {
    c.first("SELECT request_hash, plan_id, outcome, replaced_id FROM tracking_actions WHERE owner_id = ? AND action_key = ?",&params![&c.owner,key]).await
}

struct Mutation {
    action: Value,
    replayed: bool,
    created: bool,
}

async fn commit(
    c: &Request,
    key: &Value,
    input: &Value,
    hash: &Value,
    now: &Value,
) -> Result<Mutation> {
    let owner = &c.owner;
    let previous = action(c, key).await?;
    if previous.is_truthy() {
        return Ok(Mutation {
            action: previous,
            replayed: true,
            created: false,
        });
    }

    let reference=c.first("SELECT r.candidate_json, c.context_json FROM tracking_recommendations r
        JOIN tracking_contexts c ON c.owner_id = r.owner_id AND c.id = r.context_id
        JOIN routes ON routes.owner_id = r.owner_id AND routes.id = json_extract(r.candidate_json, '$.routeId')
        WHERE r.owner_id = ? AND r.id = ? AND r.departure_at > ? AND c.expires_at > ?",
        &params![owner,get(input,"recommendationRef"),now,now]).await?;
    if !reference.is_truthy() {
        return Err(c.error(
            422,
            "RECOMMENDATION_UNAVAILABLE",
            "Request a current recommendation before tracking this ride.",
        ));
    }
    let pick = parse(c, get(&reference, "candidate_json"))?;
    let route = &get(&pick, "routeId");
    let candidate = get(&pick, "candidate");
    let departure = &get(&candidate, "departureAt");
    let existing = c
        .first(
            "SELECT id FROM tracked_rides WHERE owner_id = ? AND state = 'active'
        AND finish_at > ? AND route_id = ? AND departure_at = ?",
            &params![owner, now, route, departure],
        )
        .await?;
    let token = &uuid(c)?;
    let replacement = get(input, "replaceTrackedRideId");
    let id = if existing.is_truthy() {
        get(&existing, "id")
    } else {
        uuid(c)?
    };
    // D1 batches are transactional. Only the winner of the conditional
    // account update can alter the plan or record the idempotency action.
    let guard =
        "EXISTS (SELECT 1 FROM tracking_accounts WHERE owner_id = ? AND mutation_token = ?)";
    let claim = if existing.is_truthy() {
        c.statement(
            "UPDATE tracking_accounts SET mutation_token = ? WHERE owner_id = ? AND active_id = ?
            AND NOT EXISTS (SELECT 1 FROM tracking_actions WHERE owner_id = ? AND action_key = ?)",
            &params![token, owner, &id, owner, key],
        )?
    } else {
        c.statement("UPDATE tracking_accounts SET mutation_token = ? WHERE owner_id = ? AND version = ? AND active_id IS ?
            AND EXISTS (SELECT 1 FROM routes WHERE owner_id = ? AND id = ?)
            AND NOT EXISTS (SELECT 1 FROM tracking_actions WHERE owner_id = ? AND action_key = ?)",
            &params![token,owner,get(input,"expectedTrackingVersion"),&replacement,owner,route,owner,key])?
    };
    let statements = Array::of3(
        &c.statement(
            "INSERT INTO tracking_accounts(owner_id) VALUES (?) ON CONFLICT DO NOTHING",
            &params![owner],
        )?,
        &expire(c, now)?,
        &claim,
    );
    let outcome = if existing.is_truthy() {
        "existing"
    } else {
        let context = parse(c, get(&reference, "context_json"))?;
        let zone = coalesce(get(&original(&context), "timeZone"), "UTC".into());
        let baseline = call!(
            c.host,
            "boundedJson",
            obj! {"context"=>context,"pick"=>pick},
            1_000_000
        )?;
        let mut alerts = get(input, "alerts");
        if alerts.is_undefined() {
            alerts = call!(c.host, "readAlerts", Value::NULL)?
        }
        statements.push(&c.statement(&format!("UPDATE tracked_rides SET state = 'inactive', ended_at = ?, ended_reason = 'replaced',
            version = version + 1, lease_token = NULL, lease_until = NULL WHERE owner_id = ? AND state = 'active' AND {guard}"),
            &params![now,owner,owner,token])?);
        statements.push(&c.statement(&format!("INSERT INTO tracked_rides(owner_id,id,route_id,departure_at,finish_at,time_zone,created_at,state,baseline_json,alerts_json)
            SELECT ?,?,?,?,?,?,?,'active',?,? WHERE {guard}"),
            &params![owner,&id,route,departure,get(&candidate,"finishAt"),zone,now,baseline,json(&alerts)?,owner,token])?);
        if replacement.is_truthy() {
            "replaced"
        } else {
            "created"
        }
    };
    let replaced = if existing.is_truthy() {
        Value::NULL
    } else {
        replacement
    };
    statements.push(&c.statement(
        &format!("INSERT INTO tracking_actions SELECT ?,?,?,?,?,? WHERE {guard}"),
        &params![owner, key, hash, id, outcome, replaced, owner, token],
    )?);
    statements.push(&c.statement("UPDATE tracking_accounts SET mutation_token = NULL WHERE owner_id = ? AND mutation_token = ?",
        &params![owner,token])?);
    let results = task!(c.db, "batch", statements)?;
    let winner = action(c, key).await?;
    if !winner.is_truthy() {
        return Err(conflict(c));
    }
    let performed = get(&get(&get(&results, "2"), "meta"), "changes") == 1;
    Ok(Mutation {
        action: winner,
        replayed: !performed,
        created: performed && !existing.is_truthy(),
    })
}

pub(super) async fn create(c: &Request) -> Result {
    let key = c.validate(
        "uuid",
        &coalesce(c.header("Idempotency-Key")?, Value::UNDEFINED),
    )?;
    let input = c.body("createTracking").await?;
    let now = c.iso()?;
    let hash = task!(c.host, "trackingDigest", &input)?;
    let Mutation {
        action,
        replayed,
        created,
    } = commit(c, &key, &input, &hash, &now).await?;
    if get(&action, "request_hash") != hash {
        return Err(c.error(
            409,
            "IDEMPOTENCY_CONFLICT",
            "This key was used for a different tracking action.",
        ));
    }
    let id = get(&action, "plan_id");
    let mut row = load(c, &id).await?;
    if !row.is_truthy() {
        return Err(c.error(
            409,
            "TRACKING_ERASED",
            "This tracking action was erased. Use a new key for a new action.",
        ));
    }
    if created {
        row = match refresh::run(c, &id).await {
            Ok(updated) => updated,
            Err(_) => require(c, &id).await?,
        };
    }
    c.set_header("Location", format!("/tracked-rides/{}", string(&id)?))?;
    let fields = obj! {"outcome"=>get(&action,"outcome"),"replayed"=>replayed,"replacedTrackedRideId"=>get(&action,"replaced_id")};
    detail(c, &row, &c.iso()?, fields, if created { 201 } else { 200 }).await
}
