//! Browser handoff and verifier exchange. Each transition is a conditional D1
//! write. The browser cookie never grants permission to complete the link.
use super::*;

fn invalid(c: &Request) -> Value {
    c.error(
        400,
        "INVALID_STRAVA_FLOW",
        "This connection expired or does not match this device. Please try again.",
    )
}
fn base_url(c: &Request) -> Result {
    Ok(get(&call!(c.host, "authConfig")?, "baseUrl"))
}
async fn browser_limit(c: &Request, action: &str) -> Result<()> {
    let ip = coalesce(c.header("cf-connecting-ip")?, "unknown".into());
    throttle(c, action, &ip, 30.).await
}

pub(super) async fn start(c: &Request) -> Result {
    let input = c.body("stravaStart").await?;
    throttle(c, "start", &c.owner, 5.).await?;
    let id = call!(c.host, "stravaRandom")?;
    task!(c.host, "cleanStravaFlows", &c.db)?;
    c.run("INSERT INTO strava_flows(id,owner_id,client_state,challenge,status,expires_at)
      VALUES (?, ?, ?, ?, 'created', ?) ON CONFLICT(owner_id) DO UPDATE SET id=excluded.id, client_state=excluded.client_state,
      challenge=excluded.challenge, status='created', expires_at=excluded.expires_at, athlete_id=NULL, grant_id=NULL, scopes=NULL",
      &[id.clone(),c.owner.clone(),get(&input,"state"),get(&input,"codeChallenge"),(Date::now()+600_000.).into()]).await?;
    let url = format!(
        "{}/integrations/strava/authorize?request={}",
        string(&base_url(c)?)?,
        string(&id)?
    );
    c.respond(
        obj! {"requestId"=>id,"authorizationUrl"=>url,"expiresIn"=>600},
        201,
    )
}

pub(super) async fn authorize(c: &Request) -> Result {
    let id = c.validate("stravaRequest", &get(&call!(c.host, "query")?, "request"))?;
    // A copied link must still authenticate as the original Ride On owner.
    let owner = task!(c.host, "access")?;
    browser_limit(c, "browser").await?;
    let config = task!(c.host, "stravaConfiguration")?;
    let flow = c
        .first(
            "UPDATE strava_flows SET status='authorizing'
        WHERE id=? AND owner_id=? AND status='created' AND expires_at>? RETURNING id",
            &[id.clone(), owner, Date::now().into()],
        )
        .await?;
    if !flow.is_truthy() {
        return Err(invalid(c));
    }
    call!(c.host, "stravaSetCookie", &id)?;
    let params = obj! {
        "client_id"=>get(&config,"clientId"),
        "redirect_uri"=>get(&config,"callbackUrl"),
        "response_type"=>"code","approval_prompt"=>"force",
        "scope"=>call!(get(&config,"scopes"),"join",",")?,"state"=>id
    };
    let url = call!(
        c.host,
        "stravaURL",
        "https://www.strava.com/oauth/authorize",
        params
    )?;
    call!(c.host, "redirect", url, 302)
}

async fn exchange(c: &Request, id: &Value, query: &Value) -> Result<bool> {
    let code = c.validate("stravaCode", &get(query, "code"))?;
    let scopes = c.validate("stravaScope", &coalesce(get(query, "scope"), "".into()))?;
    let athlete = task!(
        c.host,
        "stravaExchange",
        obj! {"code"=>code,"scopes"=>scopes}
    )?;
    let now = Date::now();
    let updated = c
        .first(
            "UPDATE strava_flows SET status='ready',athlete_id=?,grant_id=?,scopes=?,expires_at=?
        WHERE id=? AND status='exchanging' AND expires_at>? RETURNING id",
            &[
                get(&athlete, "athleteId"),
                get(&athlete, "grantId"),
                JSON::stringify(&get(&athlete, "scopes"))?.into(),
                (now + 60_000.).into(),
                id.clone(),
                now.into(),
            ],
        )
        .await?;
    Ok(updated.is_truthy())
}

pub(super) async fn callback(c: &Request) -> Result {
    let query = call!(c.host, "query")?;
    let id = c.validate("stravaRequest", &get(&query, "state"))?;
    if !call!(c.host, "stravaCookieMatches", &id)?.is_truthy() {
        return Err(invalid(c));
    }
    browser_limit(c, "callback").await?;
    for key in ["state", "code", "scope", "error"] {
        if call!(c.host, "stravaDuplicate", key)?.is_truthy() {
            return Err(invalid(c));
        }
    }
    let flow = c
        .first(
            "UPDATE strava_flows SET status='exchanging'
        WHERE id=? AND status='authorizing' AND expires_at>? RETURNING client_state",
            &[id.clone(), Date::now().into()],
        )
        .await?;
    if !flow.is_truthy() {
        return Err(invalid(c));
    }
    let base = base_url(c)?;
    // Neither upstream errors nor OAuth codes may reach the redirect URL.
    let outcome = if get(&query, "error").is_truthy() {
        "cancelled"
    } else if matches!(exchange(c, &id, &query).await, Ok(true)) {
        "ready"
    } else {
        "failed"
    };
    if outcome != "ready" {
        c.run("DELETE FROM strava_flows WHERE id=?", &[id]).await?;
    }
    call!(c.host, "stravaDeleteCookie")?;
    let params = obj! {"state"=>get(&flow,"client_state"),"result"=>outcome};
    let done = call!(
        c.host,
        "stravaURL",
        "/integrations/strava/done",
        params,
        base
    )?;
    call!(c.host, "redirect", done, 302)
}

pub(super) async fn complete(c: &Request) -> Result {
    let input = c.body("stravaComplete").await?;
    throttle(c, "complete", &c.owner, 30.).await?;
    let id = get(&input, "requestId");
    let challenge = task!(c.host, "stravaDigest", get(&input, "codeVerifier"))?;
    let connect=c.statement("INSERT INTO strava_connections(owner_id,athlete_id,grant_id,scopes,connected_at,generation)
        SELECT owner_id,athlete_id,grant_id,scopes,?1,id FROM strava_flows
        WHERE id=?2 AND owner_id=?3 AND challenge=?4 AND status='ready' AND expires_at>?1
        ON CONFLICT(owner_id) DO UPDATE SET athlete_id=excluded.athlete_id,grant_id=excluded.grant_id,scopes=excluded.scopes,
        connected_at=excluded.connected_at,generation=excluded.generation RETURNING *",
        &[Date::now().into(),id.clone(),c.owner.clone(),challenge.clone()])?;
    let consume = c.statement(
        "DELETE FROM strava_flows WHERE id=? AND owner_id=? AND challenge=? AND status='ready'",
        &[id, c.owner.clone(), challenge],
    )?;
    let result = task!(c.db, "batch", Array::of2(&connect, &consume)).map_err(|err| {
        if get(&err, "message")
            .as_string()
            .is_some_and(|s| s.contains("UNIQUE constraint failed: strava_connections.athlete_id"))
        {
            c.error(
                409,
                "STRAVA_ALREADY_LINKED",
                "This Strava account is connected to another Ride On account.",
            )
        } else {
            err
        }
    })?;
    let connected = get(&get(&get(&result, "0"), "results"), "0");
    if !connected.is_truthy() {
        return Err(invalid(c));
    }
    if task!(c.host, "startDefaultImport", &c.env, connected).is_err() {
        call!(c.host, "stravaInitialImportError")?;
    }
    c.json(obj! {"connected"=>true})
}
