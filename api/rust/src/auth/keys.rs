use super::*;

const DAY: f64 = 86_400_000.;
const METADATA: &str = "id, name, prefix, scopes, created_at, expires_at, revoked_at, last_used_at";

fn invalid(c: &Request) -> Value {
    c.error(
        400,
        "INVALID_KEY_REQUEST",
        "This setup has expired or is no longer available. Start again from your agent.",
    )
}
fn limit(c: &Request) -> Value {
    c.error(
        409,
        "API_KEY_LIMIT",
        "Revoke an unused API key before creating another (20 active keys maximum).",
    )
}

async fn manage(c: &Request, op: Operation) -> Result {
    // Only a recent account session may mint a credential. Any active
    // session may revoke it immediately, including an older session.
    let account = task!(c.host, "session", matches!(op, PostAuthApiKeys), true)?;
    let user = get(&get(&account, "user"), "id");
    match op {
        GetAuthApiKeys => {
            let query = c.query("listKeys")?;
            let limit = number(&get(&query, "limit"))? as u32;
            let rows=c.rows(&format!("SELECT {METADATA} FROM agent_api_keys WHERE user_id = ? AND id > ? ORDER BY id LIMIT ?"),
                &[user,coalesce(get(&query,"cursor"),"".into()),(limit+1).into()]).await?;
            let keys = Array::new();
            for row in rows.iter().take(limit as usize) {
                keys.push(&call!(c.host, "keyMetadata", row)?);
            }
            let next = if rows.length() > limit {
                get(&rows.get(limit - 1), "id")
            } else {
                Value::NULL
            };
            c.json(obj! {"keys"=>keys,"nextCursor"=>next})
        }
        DeleteAuthApiKeysId => {
            let id = c.id()?;
            let row=c.first("UPDATE agent_api_keys SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND user_id = ? RETURNING id",
                &[Date::now().into(),id,user]).await?;
            if !row.is_truthy() {
                return Err(c.error(404, "API_KEY_NOT_FOUND", "API key not found."));
            }
            c.empty(204)
        }
        PostAuthApiKeys => {
            let data = c.body("createKey").await?;
            if !task!(c.host, "existingOwner", &c.db, &user)?.is_truthy() {
                return Err(c.error(
                    403,
                    "PROFILE_REQUIRED",
                    "Finish setting up your rider profile in Ride On before creating an API key.",
                ));
            }
            let now = Date::now();
            let key = call!(c.host, "generateKey")?;
            let expiry = now + number(&get(&data, "expiresInDays"))? * DAY;
            let row=c.first(&format!("INSERT INTO agent_api_keys (id, user_id, name, prefix, token_hash, scopes, created_at, expires_at)
                SELECT ?, ?, ?, ?, ?, ?, ?, ?
                WHERE (SELECT COUNT(*) FROM agent_api_keys WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?) < 20
                RETURNING {METADATA}"),
                &[call!(c.host,"newId")?,user.clone(),get(&data,"name"),string(&key)?.chars().take(17).collect::<String>().into(),
                    task!(c.host,"hashKey",&key)?,JSON::stringify(&get(&data,"scopes"))?.into(),now.into(),expiry.into(),user,now.into()]).await?;
            if !row.is_truthy() {
                return Err(limit(c));
            }
            c.respond(
                extend(&obj! {"key"=>key}, &call!(c.host, "keyMetadata", row)?),
                201,
            )
        }
        _ => Err(c.missing()),
    }
}

async fn throttle(c: &Request, action: &str, maximum: f64) -> Result<()> {
    let ip = coalesce(c.header("cf-connecting-ip")?, "unknown".into());
    let key = task!(
        c.host,
        "hashKey",
        format!("key-setup:{action}:{}", string(&ip)?)
    )?;
    let row = c
        .first(
            "INSERT INTO auth_browser_limits (key, window, count) VALUES (?, ?, 1)
        ON CONFLICT (key) DO UPDATE SET window = MAX(window, excluded.window),
        count = CASE WHEN window >= excluded.window THEN count + 1 ELSE 1 END RETURNING count",
            &[key, minute(c)?.into()],
        )
        .await?;
    if !row.is_truthy() || number(&get(&row, "count"))? > maximum {
        limited(
            c,
            "SETUP_RATE_LIMITED",
            "Too many setup requests. Try again in a minute.",
        )?;
    }
    Ok(())
}
fn status(row: &Value) -> Result {
    let state = get(row, "status");
    if state == "pending" && number(&get(row, "expires_at"))? <= Date::now() {
        return Ok("expired".into());
    }
    Ok(state)
}
async fn lookup(c: &Request, id: &Value) -> Result {
    c.first(
        "SELECT * FROM agent_key_requests WHERE id = ? AND expires_at > ?",
        &[id.clone(), (Date::now() - DAY).into()],
    )
    .await
}

async fn setup(c: &Request, start: bool) -> Result {
    let credential = task!(c.host, "proof")?;
    let hash = get(&credential, "hash");
    let data = if start {
        c.body("createKey").await?
    } else {
        c.body("keyPoll").await?
    };
    let mut scopes = Value::UNDEFINED;
    if start {
        scopes = JSON::stringify(&get(&data, "scopes"))?.into();
        let batch=Array::of3(
            &c.statement("DELETE FROM agent_key_requests WHERE expires_at < ?",&[(Date::now()-DAY).into()])?,
            &c.statement("DELETE FROM auth_browser_limits WHERE window < ?",&[(minute(c)?-10.).into()])?,
            &c.statement("INSERT INTO agent_key_requests (id, key_id, token_hash, prefix, name, scopes, expires_in_days, status, expires_at)
                SELECT ?, ?, ?, ?, ?, ?, ?, 'pending', ?
                WHERE NOT EXISTS (SELECT 1 FROM agent_api_keys WHERE token_hash = ?)
                ON CONFLICT(token_hash) DO NOTHING",
                &[task!(c.host,"hashKey",call!(c.host,"newId")?)?,call!(c.host,"newId")?,hash.clone(),get(&credential,"prefix"),
                    get(&data,"name"),scopes.clone(),get(&data,"expiresInDays"),(Date::now()+900_000.).into(),hash.clone()])?
        );
        task!(c.db, "batch", batch)?;
    }
    let row = c
        .first(
            "SELECT * FROM agent_key_requests WHERE token_hash = ? AND expires_at > ?",
            &[hash.clone(), (Date::now() - DAY).into()],
        )
        .await?;
    if start {
        if !row.is_truthy()
            || get(&row, "name") != get(&data, "name")
            || get(&row, "scopes") != scopes
            || get(&row, "expires_in_days") != get(&data, "expiresInDays")
        {
            return Err(c.error(
                409,
                "SETUP_CONFLICT",
                "This credential already belongs to another setup. Resume the original request.",
            ));
        }
        let id = get(&row, "id");
        let base = string(&get(&call!(c.host, "authConfig")?, "baseUrl"))?;
        let uri = format!("{base}/auth/agents/key?request={}", string(&id)?);
        return c.respond(obj!{"requestId"=>&id,"verificationUri"=>uri,"userCode"=>call!(c.host,"comparisonCode",&id)?,
            "expiresAt"=>Date::new(&get(&row,"expires_at")).to_iso_string(),"interval"=>5,"status"=>status(&row)?},201);
    }
    if !row.is_truthy() {
        return Err(invalid(c));
    }
    if get(&row, "status") != "approved" {
        return c.json(obj! {"status"=>status(&row)?});
    }
    let key=c.first(&format!("SELECT {METADATA} FROM agent_api_keys WHERE id = ? AND token_hash = ? AND revoked_at IS NULL AND expires_at > ?"),
        &[get(&row,"key_id"),hash,Date::now().into()]).await?;
    if !key.is_truthy() {
        return Err(invalid(c));
    }
    let user = c
        .first(
            "SELECT email FROM auth_user WHERE id = ?",
            &[get(&row, "user_id")],
        )
        .await?;
    c.json(obj!{"status"=>"approved","credential"=>call!(c.host,"keyMetadata",key)?,"account"=>obj!{"email"=>get(&user,"email")}})
}

async fn decision(c: &Request) -> Result {
    let account = task!(c.host, "session", true, true)?;
    let user = get(&get(&account, "user"), "id");
    let data = c.body("keyDecision").await?;
    let id = get(&data, "requestId");
    let row = lookup(c, &id).await?;
    if !row.is_truthy()
        || get(&data, "userCode") != call!(c.host, "comparisonCode", &id)?
        || get(&row, "status") == "denied"
    {
        return Err(invalid(c));
    }
    if get(&row, "status") == "approved" {
        if get(&row, "user_id") != user {
            return Err(invalid(c));
        }
        return c.json(obj! {"status"=>"approved"});
    }
    if number(&get(&row, "expires_at"))? <= Date::now() {
        return Err(invalid(c));
    }
    if !get(&data, "accept").is_truthy() {
        let denied=c.first("UPDATE agent_key_requests SET status = 'denied', user_id = ? WHERE id = ? AND status = 'pending' AND expires_at > ? RETURNING id",
            &[user,id,Date::now().into()]).await?;
        if !denied.is_truthy() {
            return Err(invalid(c));
        }
        return c.json(obj! {"status"=>"denied"});
    }
    if !task!(c.host, "existingOwner", &c.db, &user)?.is_truthy() {
        return Err(c.error(
            403,
            "PROFILE_REQUIRED",
            "Sign in to the Ride On account that already owns your rider profile.",
        ));
    }
    // A single D1 transaction creates and approves the key. The insert
    // guards both the pending state and the account's active key limit.
    let now = Date::now();
    let batch=Array::of2(
        &c.statement("INSERT INTO agent_api_keys (id, user_id, name, prefix, token_hash, scopes, created_at, expires_at)
            SELECT key_id, ?, name, prefix, token_hash, scopes, ?, ? + expires_in_days * ?
            FROM agent_key_requests WHERE id = ? AND status = 'pending' AND expires_at > ?
            AND (SELECT COUNT(*) FROM agent_api_keys WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?) < 20",
            &[user.clone(),now.into(),now.into(),DAY.into(),id.clone(),now.into(),user.clone(),now.into()])?,
        &c.statement("UPDATE agent_key_requests SET status = 'approved', user_id = ?
            WHERE id = ? AND status = 'pending' AND expires_at > ?
            AND EXISTS (SELECT 1 FROM agent_api_keys WHERE id = agent_key_requests.key_id AND user_id = ?)
            RETURNING id",&[user.clone(),id.clone(),now.into(),user.clone()])?
    );
    let results = array(&task!(c.db, "batch", batch)?)?;
    if array(&get(&results.get(1), "results"))?.length() == 0 {
        let latest = lookup(c, &id).await?;
        if get(&latest, "status") == "pending" {
            return Err(limit(c));
        }
        if get(&latest, "status") != "approved" || get(&latest, "user_id") != user {
            return Err(invalid(c));
        }
    }
    c.json(obj! {"status"=>"approved"})
}

pub(super) async fn handle(c: &Request, op: Operation) -> Result {
    match op {
        GetAuthApiKeys | PostAuthApiKeys | DeleteAuthApiKeysId => return manage(c, op).await,
        GetAuthAgentsKey => throttle(c, "page", 60.).await?,
        PostAuthApiKeyRequests => throttle(c, "start", 5.).await?,
        PostAuthApiKeyRequestsDecision => throttle(c, "decision", 30.).await?,
        PostAuthApiKeyRequestsStatus => throttle(c, "poll", 30.).await?,
        _ => return Err(c.missing()),
    }
    // Read back the same primary session after writes, including concurrent
    // decisions. The setup credential itself never crosses to the phone.
    let mut primary = Request::new(c.host.clone());
    primary.db = call!(c.db, "withSession", "first-primary")?;
    match op {
        GetAuthAgentsKey => {
            let id = c.validate("requestId", &get(&call!(c.host, "query")?, "request"))?;
            let row = lookup(&primary, &id).await?;
            task!(c.host, "keyPage", id, row)
        }
        PostAuthApiKeyRequestsDecision => decision(&primary).await,
        _ => setup(&primary, matches!(op, PostAuthApiKeyRequests)).await,
    }
}

fn bearer(header: &str) -> Option<&str> {
    let (scheme, key) = header.split_once(' ')?;
    let suffix = key.get(9..)?;
    if scheme.eq_ignore_ascii_case("bearer")
        && key[..9].eq_ignore_ascii_case("ro_agent_")
        && suffix.len() == 64
        && suffix.bytes().all(|b| b.is_ascii_hexdigit())
    {
        Some(key)
    } else {
        None
    }
}

fn unauthorized(c: &Request) -> Result {
    Err(call!(
        c.host,
        "error",
        401,
        "INVALID_API_KEY",
        "A valid account API key is required.",
        obj! {"WWW-Authenticate"=>"Bearer realm=\"ride-on-agent-api\""}
    )?)
}

pub(super) async fn access(c: &Request) -> Result {
    // Never fall back to app sessions, OAuth tokens or cookies. Re-evaluate
    // revocation and expiry on the primary for every invocation.
    let authorization = c.header("Authorization")?.as_string().unwrap_or_default();
    let Some(token) = bearer(&authorization) else {
        return unauthorized(c);
    };
    let hash = task!(c.host, "hashKey", token)?;
    let now = Date::now();
    let window = (now / 60_000.).floor();
    let db = call!(c.db, "withSession", "first-primary")?;
    let key = task!(
        statement(
            &db,
            "SELECT k.id, k.scopes, o.owner_id FROM agent_api_keys k
        JOIN auth_user_owners o ON o.auth_user_id = k.user_id
        WHERE k.token_hash = ? AND k.revoked_at IS NULL AND k.expires_at > ?",
            &[hash, now.into()]
        )?,
        "first"
    )?;
    if !key.is_truthy() {
        return unauthorized(c);
    }
    let id = get(&key, "id");
    // Atomic admission checks the key again to close a concurrent revocation.
    let admitted = task!(
        statement(
            &db,
            "UPDATE agent_api_keys SET last_used_at = MAX(COALESCE(last_used_at, 0), ?),
        request_window = MAX(request_window, ?),
        request_count = CASE WHEN request_window >= ? THEN request_count + 1 ELSE 1 END
        WHERE id = ? AND revoked_at IS NULL AND expires_at > ?
        AND (request_window < ? OR request_count < 60) RETURNING id",
            &[
                now.into(),
                window.into(),
                window.into(),
                id.clone(),
                now.into(),
                window.into()
            ]
        )?,
        "first"
    )?;
    if !admitted.is_truthy() {
        let active=task!(statement(&db,"SELECT id FROM agent_api_keys WHERE id = ? AND revoked_at IS NULL AND expires_at > ?",
            &[id,now.into()])?,"first")?;
        if !active.is_truthy() {
            return unauthorized(c);
        }
        let delay = 60 - (now as u64 / 1000) % 60;
        return Err(call!(
            c.host,
            "error",
            429,
            "RATE_LIMITED",
            "API key request limit reached (60 requests per minute).",
            obj! {"Retry-After"=>delay.to_string()}
        )?);
    }
    Ok(obj! {"ownerId"=>get(&key,"owner_id"),"scopes"=>JSON::parse(&string(&get(&key,"scopes"))?)?})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_scoped_api_key_bearers() {
        let key = format!("ro_agent_{}", "0b".repeat(32));
        assert_eq!(bearer(&format!("beArEr {key}")), Some(key.as_str()));
        for bad in [
            format!("Basic {key}"),
            format!("Bearer  {key}"),
            format!("Bearer {key}0"),
            format!("Bearer {key} "),
            format!("Bearer {}", "1".repeat(64)),
            "Bearer ro_agent🚲".into(),
        ] {
            assert!(bearer(&bad).is_none());
        }
    }
}
