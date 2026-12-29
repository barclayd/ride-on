//! Ride On policy around the Better Auth SDK. Keep credential expiry on the
//! provider clock. Only the shared rate-limit window uses the injected clock.
use crate::{
    bridge::*,
    router::Operation::{self, *},
};
use js_sys::{Array, Date, JSON};
mod browser;
mod keys;

fn allowed(method: &str, path: &str) -> bool {
    match method {
        "GET" => matches!(
            path,
            "/oauth2/authorize"
                | "/oauth2/public-client"
                | "/get-session"
                | "/list-sessions"
                | "/list-accounts"
                | "/callback/google"
                | "/callback/apple"
                | "/passkey/generate-register-options"
                | "/passkey/generate-authenticate-options"
                | "/passkey/list-user-passkeys"
        ),
        "POST" => matches!(
            path,
            "/oauth2/token"
                | "/oauth2/register"
                | "/oauth2/revoke"
                | "/oauth2/consent"
                | "/sign-in/social"
                | "/link-social"
                | "/unlink-account"
                | "/sign-out"
                | "/revoke-session"
                | "/revoke-sessions"
                | "/revoke-other-sessions"
                | "/callback/apple"
                | "/passkey/verify-registration"
                | "/passkey/verify-authentication"
                | "/passkey/update-passkey"
                | "/passkey/delete-passkey"
        ),
        _ => false,
    }
}
fn provider(c: &Request, config: &Value, id: &Value) -> Result<()> {
    if (id == "google" && get(config, "google").is_truthy())
        || (id == "apple" && get(config, "apple").is_truthy())
    {
        return Ok(());
    }
    Err(c.error(
        503,
        "PROVIDER_NOT_CONFIGURED",
        "This login provider is not configured.",
    ))
}

pub async fn vendor(c: &Request, method: &str, path: &str) -> Result {
    if !allowed(method, path) {
        return Err(c.missing());
    }
    let config = get(&call!(c.host, "sdk")?, "config");
    if !matches!(
        path,
        "/callback/google"
            | "/callback/apple"
            | "/oauth2/token"
            | "/oauth2/register"
            | "/oauth2/revoke"
    ) {
        call!(c.host, "checkOrigin")?;
    }
    if matches!(
        path,
        "/link-social"
            | "/unlink-account"
            | "/passkey/generate-register-options"
            | "/passkey/verify-registration"
            | "/passkey/delete-passkey"
            | "/passkey/update-passkey"
    ) {
        task!(c.host, "session", true, false)?;
    }
    let body = if matches!(path, "/sign-in/social" | "/link-social") {
        let data = c.body("socialInput").await?;
        provider(c, &config, &get(&data, "provider"))?;
        JSON::stringify(&data)?.into()
    } else if get(&c.raw, "body").is_truthy() {
        task!(c.host, "bytes", 64000)?
    } else {
        Value::UNDEFINED
    };
    let response = task!(c.host, "vendor", body)?;
    if path == "/passkey/generate-authenticate-options" && get(&response, "ok").is_truthy() {
        return task!(c.host, "passkeyOptions", response);
    }
    Ok(response)
}

pub async fn mcp(c: &Request) -> Result {
    let config = get(&call!(c.host, "sdk")?, "config");
    let base = string(&get(&config, "baseUrl"))?;
    let origin = c.header("Origin")?;
    if origin.is_truthy()
        && origin != base
        && !array(&get(&config, "trustedOrigins"))?.includes(&origin, 0)
    {
        return c.respond(obj! {"error"=>"Untrusted origin."}, 403);
    }
    let access = task!(c.host, "mcpAccess")?;
    if !access.is_truthy() {
        let scopes = string(&get(&c.host, "agentScopes"))?;
        c.set_header("WWW-Authenticate",format!("Bearer resource_metadata=\"{base}/.well-known/oauth-protected-resource/mcp\", scope=\"{scopes} offline_access\""))?;
        return c.respond(obj! {"error"=>"OAuth authorisation is required."}, 401);
    }
    let binding = task!(c.host, "existingOwner", &c.db, get(&access, "userId"))?;
    if !binding.is_truthy() {
        return c.respond(
            obj! {"error"=>"Finish setting up your rider profile in Ride On."},
            403,
        );
    }
    if get(&c.raw, "method") != "POST" {
        c.set_header("Allow", "POST")?;
        return c.empty(405);
    }
    task!(
        c.host,
        "mcp",
        get(&binding, "owner_id"),
        get(&access, "scopes"),
        format!("{base}/mcp")
    )
}

async fn agent(c: &Request) -> Result {
    let access = keys::access(c).await?;
    let op = call!(c.host, "agentOperation", get(&access, "ownerId"), &c.param)?;
    if !op.is_truthy() {
        return Err(c.error(404, "OPERATION_NOT_FOUND", "Unknown agent operation."));
    }
    let required = array(&get(&op, "requiredScopes"))?;
    let scopes = array(&get(&access, "scopes"))?;
    let missing: Array = required.iter().filter(|s| !scopes.includes(s, 0)).collect();
    if missing.length() > 0 {
        let challenge = format!(
            "Bearer error=\"insufficient_scope\", scope=\"{}\"",
            String::from(required.join(" "))
        );
        let message = format!(
            "Required permissions: {}.",
            String::from(missing.join(", "))
        );
        return Err(call!(
            c.host,
            "error",
            403,
            "INSUFFICIENT_SCOPE",
            message,
            obj! {"WWW-Authenticate"=>challenge}
        )?);
    }
    let max = if c.param == "add_route" || c.param == "score_route_file" {
        10_000_000
    } else {
        64_000
    };
    let input = c.read("agentInput", max).await?;
    let parsed = call!(c.host, "parseAgent", get(&op, "inputSchema"), input)?;
    let result = match call!(op, "run", parsed) {
        Ok(value) => resolve(value).await,
        Err(e) => Err(e),
    };
    match result {
        Ok(value) => c.json(value),
        Err(e) if call!(c.host, "inputError", &e)?.is_truthy() => {
            Err(c.error(400, "INVALID_INPUT", "Check the ride date and window."))
        }
        Err(e) => Err(e),
    }
}
fn minute(c: &Request) -> Result<f64> {
    Ok((number(&call!(c.now()?, "getTime")?)? / 60_000.).floor())
}
fn limited(c: &Request, code: &str, message: &str) -> Result {
    Err(call!(
        c.host,
        "error",
        429,
        code,
        message,
        obj! {"Retry-After"=>"60"}
    )?)
}
async fn grants(c: &Request, op: Operation) -> Result {
    let account = task!(c.host, "session", false, false)?;
    let id = get(&get(&account, "user"), "id");
    if matches!(op, PostAuthAgentsRevoke) {
        let client = get(&c.body("revokeGrant").await?, "clientId");
        let args = [id, client];
        let batch = Array::new();
        for table in ["oauthAccessToken", "oauthRefreshToken", "oauthConsent"] {
            batch.push(&c.statement(
                &format!("DELETE FROM {table} WHERE userId = ? AND clientId = ?"),
                &args,
            )?);
        }
        task!(c.db, "batch", batch)?;
        return c.json(obj! {"revoked"=>true});
    }
    let rows=c.rows("SELECT c.clientId, c.scopes, a.name FROM oauthConsent c JOIN oauthClient a ON a.clientId = c.clientId WHERE c.userId = ? ORDER BY c.createdAt DESC",&[id]).await?;
    let connections = Array::new();
    for row in rows.iter() {
        connections.push(&obj!{"clientId"=>get(&row,"clientId"),"name"=>get(&row,"name"),"permissions"=>call!(c.host,"permissions",get(&row,"scopes"))?});
    }
    c.json(obj! {"connections"=>connections})
}
pub async fn handle(c: &Request, op: Operation) -> Result {
    match op {
        GetAuthProviders => {
            let configured = get(&c.env, "AUTH_CONFIG_JSON").is_truthy();
            let providers = Array::new();
            if configured {
                let config = call!(c.host, "authConfig")?;
                for id in ["google", "apple"] {
                    if get(&config, id).is_truthy() {
                        providers.push(&id.into());
                    }
                }
            }
            c.json(obj! {"providers"=>providers,"configured"=>configured,"passkeys"=>configured})
        }
        GetAuthMe => {
            let account = task!(c.host, "session", false, true)?;
            let user = get(&account, "user");
            let session = get(&account, "session");
            let id = get(&user, "id");
            let data = all(&[
                call!(c.host, "existingOwner", &c.db, &id)?,
                call!(c.host, "linkedProviders", &c.db, id)?,
            ])
            .await?;
            c.json(obj!{"user"=>extend(&user,&obj!{"providers"=>data.get(1)}),"ownerId"=>null(get(&data.get(0),"owner_id")),
                "session"=>obj!{"id"=>get(&session,"id"),"expiresAt"=>get(&session,"expiresAt")}})
        }
        GetApiAuthError => Err(c.error(
            400,
            "LOGIN_FAILED",
            "Sign-in did not complete. Please try again.",
        )),
        GetAuthAgentsPageJs => {
            c.set_header("Content-Type", "text/javascript; charset=utf-8")?;
            call!(c.host, "body", get(&c.host, "agentPageScript"))
        }
        GetAuthAgentsSignIn => task!(c.host, "signInPage"),
        GetAuthAgentsConsent => task!(c.host, "consentPage"),
        GetAuthAgents => task!(c.host, "connectionsPage"),
        GetAuthAgentsConnections | PostAuthAgentsRevoke => grants(c, op).await,
        PostAgentV1Tool => agent(c).await,
        GetAuthBrowserAuthorize
        | GetAuthBrowserComplete
        | GetAuthBrowserDone
        | PostAuthBrowserExchange
        | PostAuthBrowserStart => browser::handle(c, op).await,
        _ => keys::handle(c, op).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sdk_is_allowlisted_by_path_and_method() {
        assert!(allowed("POST", "/callback/apple"));
        assert!(allowed("GET", "/callback/apple"));
        assert!(!allowed("GET", "/sign-out"));
        assert!(!allowed("POST", "/callback/google"));
        assert!(!allowed("GET", "/admin/list-users"));
        assert!(!allowed("POST", "/sign-up/email"));
        assert!(!allowed("GET", "/get-session/"));
    }
}
