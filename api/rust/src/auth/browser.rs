//! One-time browser handoff. The browser owns the first-party state cookie,
//! the client retains the verifier, and D1 consumes a valid code atomically.
use super::*;
const COOKIE: &str = "__Host-ride-on.handoff=";

fn invalid(c: &Request) -> Value {
    c.error(
        400,
        "INVALID_LOGIN_FLOW",
        "This login has expired, was already used, or does not match this client.",
    )
}

async fn throttle(c: &Request, action: &str) -> Result<()> {
    let ip = coalesce(c.header("cf-connecting-ip")?, "unknown".into());
    let key = task!(c.host, "sha256", format!("{action}:{}", string(&ip)?))?;
    let row = c
        .first(
            "INSERT INTO auth_browser_limits (key, window, count) VALUES (?, ?, 1)
        ON CONFLICT (key) DO UPDATE SET window = excluded.window,
        count = CASE WHEN window = excluded.window THEN count + 1 ELSE 1 END RETURNING count",
            &[key, minute(c)?.into()],
        )
        .await?;
    if !row.is_truthy() || number(&get(&row, "count"))? > 30. {
        limited(
            c,
            "LOGIN_RATE_LIMITED",
            "Too many login attempts. Try again in a minute.",
        )?;
    }
    Ok(())
}

fn request_id(c: &Request) -> Result {
    c.validate("opaque", &get(&call!(c.host, "query")?, "request"))
}

pub(super) async fn handle(c: &Request, op: Operation) -> Result {
    match op {
        PostAuthBrowserStart => {
            let config = call!(c.host, "authConfig")?;
            throttle(c, "start").await?;
            let data = c.body("loginStart").await?;
            let redirect = get(&data, "redirectUri");
            if !array(&get(&config, "clientRedirects"))?.includes(&redirect, 0) {
                return Err(c.error(
                    400,
                    "INVALID_REDIRECT",
                    "Register this exact client redirect URL before using it.",
                ));
            }
            let service = get(&data, "provider");
            provider(c, &config, &service)?;
            let id = call!(c.host, "random")?;
            let now = Date::now();
            let batch=Array::of3(
                &c.statement("DELETE FROM auth_browser_flows WHERE expires_at < ?",&[now.into()])?,
                &c.statement("DELETE FROM auth_browser_limits WHERE window < ?",&[(minute(c)?-10.).into()])?,
                &c.statement("INSERT INTO auth_browser_flows (id, provider, redirect_uri, client_state, challenge, status, expires_at)
                    VALUES (?, ?, ?, ?, ?, 'created', ?)",&[id.clone(),service,redirect,get(&data,"state"),get(&data,"codeChallenge"),(now+600_000.).into()])?
            );
            task!(c.db, "batch", batch)?;
            let url = format!(
                "{}/auth/browser/authorize?request={}",
                string(&get(&config, "baseUrl"))?,
                string(&id)?
            );
            c.respond(obj! {"authorizationUrl"=>url,"expiresIn"=>600}, 201)
        }
        GetAuthBrowserAuthorize => {
            let id = request_id(c)?;
            let config = get(&call!(c.host, "sdk")?, "config");
            throttle(c, "authorize").await?;
            let row = c
                .first(
                    "UPDATE auth_browser_flows SET status = 'authorizing', started_at = ?
                WHERE id = ? AND status = 'created' AND expires_at > ? RETURNING *",
                    &[Date::now().into(), id.clone(), Date::now().into()],
                )
                .await?;
            if !row.is_truthy() {
                return Err(invalid(c));
            }
            let id = string(&id)?;
            let callback = format!(
                "{}/auth/browser/complete?request={id}",
                string(&get(&config, "baseUrl"))?
            );
            let result = task!(c.host, "startLogin", callback, get(&row, "provider"))?;
            if !get(&result, "ok").is_truthy() {
                return Err(c.error(
                    502,
                    "LOGIN_START_FAILED",
                    "Unable to start sign-in. Please try again.",
                ));
            }
            let url = get(&c.validate("loginUrl", &task!(result, "json")?)?, "url");
            call!(
                c.host,
                "loginRedirect",
                result,
                url,
                format!("{COOKIE}{id}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600")
            )
        }
        GetAuthBrowserComplete => {
            let id = request_id(c)?;
            let cookies = c.header("Cookie")?.as_string().unwrap_or_default();
            if cookies
                .split(';')
                .find_map(|part| part.trim().strip_prefix(COOKIE))
                != Some(&string(&id)?)
            {
                return Err(invalid(c));
            }
            let session = get(&task!(c.host, "session", false, false)?, "session");
            let code = call!(c.host, "random")?;
            let flow=c.first("UPDATE auth_browser_flows SET status = 'complete', code_hash = ?, session_id = ?, expires_at = ?
                WHERE id = ? AND status = 'authorizing' AND expires_at > ? AND started_at <= ? RETURNING *",
                &[task!(c.host,"sha256",&code)?,get(&session,"id"),(Date::now()+60_000.).into(),id,Date::now().into(),call!(get(&session,"createdAt"),"getTime")?]).await?;
            if !flow.is_truthy() {
                return Err(invalid(c));
            }
            let dest = call!(
                c.host,
                "destination",
                get(&flow, "redirect_uri"),
                code,
                get(&flow, "client_state")
            )?;
            c.set_header(
                "Set-Cookie",
                format!("{COOKIE}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0"),
            )?;
            call!(c.host, "redirect", dest, 302)
        }
        GetAuthBrowserDone => {
            c.set_header(
                "Content-Security-Policy",
                "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
            )?;
            call!(c.host, "html", get(&c.host, "browserDone"))
        }
        PostAuthBrowserExchange => {
            let config = get(&call!(c.host, "sdk")?, "config");
            throttle(c, "exchange").await?;
            let data = c.body("exchange").await?;
            let redirect = get(&data, "redirectUri");
            if !array(&get(&config, "clientRedirects"))?.includes(&redirect, 0) {
                return Err(invalid(c));
            }
            let hashes = all(&[
                call!(c.host, "sha256", get(&data, "code"))?,
                call!(c.host, "sha256", get(&data, "codeVerifier"))?,
            ])
            .await?;
            let flow=c.first("DELETE FROM auth_browser_flows WHERE code_hash = ? AND challenge = ?
                AND redirect_uri = ? AND status = 'complete' AND expires_at > ? RETURNING session_id",
                &[hashes.get(0),hashes.get(1),redirect,Date::now().into()]).await?;
            if !flow.is_truthy() {
                return Err(invalid(c));
            }
            let row = c
                .first(
                    "SELECT token FROM auth_session WHERE id = ?",
                    &[get(&flow, "session_id")],
                )
                .await?;
            if !row.is_truthy() {
                return Err(invalid(c));
            }
            let token = get(&row, "token");
            let account = task!(c.host, "sessionToken", &token)?;
            if !account.is_truthy() {
                return Err(invalid(c));
            }
            c.json(obj!{"token"=>token,"tokenType"=>"Bearer","expiresAt"=>get(&get(&account,"session"),"expiresAt"),"user"=>get(&account,"user")})
        }
        _ => Err(c.missing()),
    }
}
