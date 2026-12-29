#[macro_use]
mod bridge;
mod agents;
mod auth;
mod conditions;
mod jobs;
mod library;
mod planning;
mod rides;
mod router;
mod routes;
mod scoring;
mod strava;
mod tracking;
mod users;

use bridge::*;
use router::Operation::*;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn operations() -> js_sys::Array {
    router::ROUTES
        .iter()
        .map(|(spec, _)| JsValue::from_str(spec))
        .collect()
}

fn cors(c: &Request) -> Result<bool> {
    let Some(origin) = c.header("Origin")?.as_string().filter(|s| !s.is_empty()) else {
        return Ok(false);
    };
    if !origin.starts_with("safari-web-extension://") {
        if !get(&c.env, "AUTH_CONFIG_JSON").is_truthy() {
            return Ok(false);
        }
        let config = call!(c.host, "authConfig")?;
        let trusted = js_sys::Array::from(&get(&config, "trustedOrigins"));
        if get(&config, "baseUrl") != origin && !trusted.includes(&JsValue::from_str(&origin), 0) {
            return Ok(false);
        }
        c.set_header("Access-Control-Allow-Credentials", "true")?;
    }
    c.set_header("Access-Control-Allow-Origin", origin)?;
    c.set_header(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization, Idempotency-Key",
    )?;
    c.set_header(
        "Access-Control-Allow-Methods",
        "GET, POST, PATCH, PUT, DELETE, OPTIONS",
    )?;
    c.set_header("Access-Control-Expose-Headers", "set-auth-token")?;
    c.set_header("Vary", "Origin")?;
    Ok(true)
}

#[wasm_bindgen]
pub async fn dispatch(host: Value, method: String, path: String) -> Result {
    let mut c = Request::new(host);
    c.set_header("Cache-Control", "no-store")?;
    let allowed = cors(&c)?;
    if method == "OPTIONS" {
        return c.empty(if allowed { 204 } else { 403 });
    }

    let verb = if method == "HEAD" { "GET" } else { &method };
    let key = format!("{verb} {path}");
    let hit = router::find(&key);
    if let Some((op, param)) = hit {
        if let Some((name, value)) = param {
            c.param = call!(c.host, "parameter", name, value)?;
        }
        match op {
            GetHealth => {
                let tag=get(&get(&c.env,"CF_VERSION_METADATA"),"tag");
                return c.json(obj!{
                    "ok"=>true,"version"=>get(&c.host,"version"),"algorithmVersion"=>get(&c.host,"algorithm"),
                    "revision"=>if tag.is_truthy(){tag}else{Value::NULL}
                })
            }
            GetWellKnownAppleAppSiteAssociation => return c.json(obj!{"webcredentials"=>obj!{"apps"=>js_sys::Array::of1(&"R2GGK3VN2C.com.danbarclay.rideon".into())}}),
            GetWellKnownOauthAuthorizationServerApiAuth|GetWellKnownOauthProtectedResource|GetWellKnownOauthProtectedResourceMcp|GetApiAuthWellKnownOauthAuthorizationServer => {c.load("loadIdentity")?;return task!(c.host,"discovery")},
            _=>{}
        }
    }
    // The agent UI is registered before the API referrer middleware.
    // Its key approval page has a separate, restrictive policy.
    if !matches!(
        hit,
        Some((
            GetAuthAgents
                | GetAuthAgentsPageJs
                | GetAuthAgentsSignIn
                | GetAuthAgentsConnections
                | GetAuthAgentsConsent
                | PostAuthAgentsRevoke,
            _
        ))
    ) {
        c.set_header("Referrer-Policy", "no-referrer")?;
    }
    if path == "/mcp" {
        return auth::mcp(c.load("loadIdentity")?).await;
    }
    if path.starts_with("/api/auth/") && !matches!(hit, Some((GetApiAuthError, _))) {
        return auth::vendor(c.load("loadIdentity")?, &method, &path["/api/auth".len()..]).await;
    }
    if matches!(hit, Some((GetAuthAgentsKey, _))) {
        call!(c.host, "pageHeaders")?;
    }
    if router::private(&path) {
        c.owner = task!(c.host, "access")?;
        if (path.starts_with("/history/") || path == "/connections/strava/imports")
            && !call!(c.host, "importsEnabled")?.is_truthy()
        {
            return Err(c.error(
                503,
                "STRAVA_IMPORT_DISABLED",
                "Strava ride importing is not available yet.",
            ));
        }
    }
    let (op, _) = hit.ok_or_else(|| c.missing())?;
    match op {
        GetHealth
        | GetWellKnownAppleAppSiteAssociation
        | GetWellKnownOauthAuthorizationServerApiAuth
        | GetWellKnownOauthProtectedResource
        | GetWellKnownOauthProtectedResourceMcp
        | GetApiAuthWellKnownOauthAuthorizationServer => unreachable!(),
        PostUsers
        | GetUsersMe
        | PatchUsersMe
        | DeleteUsersMePause
        | PutUsersMePause
        | GetRouteSources
        | PostRouteImports
        | GetRouteSelection
        | PutRouteSelection
        | GetRoutePlans
        | PutRoutePlansRouteId
        | DeleteRoutePlansRouteId
        | GetRoutes
        | GetRoutesId
        | DeleteRoutesId
        | GetRoutesIdSurface
        | GetRoutesIdGeometry
        | GetRoutesIdElevation
        | GetRoutesIdGpx
        | PostRoutes
        | PutRoutesIdGeometry => library::handle(c.load("loadLibrary")?, op).await,
        PostRecommendations
        | PostRecommendationsNextWindows
        | PostRecommendationsRoadConditions
        | PostGroundAssessment
        | PostGroundEvidence
        | GetWeatherProviders => planning::handle(c.load("loadPlanning")?, op).await,
        GetAuthAgents
        | GetAuthAgentsKey
        | GetAuthAgentsPageJs
        | GetAuthAgentsSignIn
        | GetAuthAgentsConnections
        | GetAuthAgentsConsent
        | GetAuthApiKeys
        | PostAuthApiKeys
        | DeleteAuthApiKeysId
        | GetAuthProviders
        | GetAuthMe
        | GetAuthBrowserAuthorize
        | GetAuthBrowserComplete
        | GetAuthBrowserDone
        | PostAuthBrowserExchange
        | PostAuthBrowserStart
        | PostAuthApiKeyRequests
        | PostAuthApiKeyRequestsDecision
        | PostAuthApiKeyRequestsStatus
        | PostAuthAgentsRevoke
        | PostAgentV1Tool
        | GetApiAuthError => auth::handle(c.load("loadIdentity")?, op).await,
        GetRides | GetRidesId | PostRides | PostRidesSummaries | PatchRidesId
        | PutRidesIdGeometry | DeleteRidesId | GetRidesIdWeather | PutRidesIdExperience
        | GetRecommendationsId | GetUsersMeLearning | PatchUsersMeLearning => {
            rides::handle(c.load("loadRides")?, op).await
        }
        GetNotificationsOpen
        | GetNotificationsPageJs
        | GetPushDevicesConfig
        | GetPushDevices
        | DeletePushDevicesId
        | PutPushDevicesId
        | PatchPushDevicesId
        | GetTrackedRidesIdNotifications
        | GetTrackedRides
        | GetTrackedRidesId
        | GetTrackedRidesIdAssessments
        | PostTrackedRides
        | PatchTrackedRidesId
        | PostTrackedRidesIdRefresh
        | DeleteTrackedRidesId => tracking::handle(c.load("loadTracking")?, op).await,
        GetConnectionsStrava
        | GetConnectionsStravaImports
        | GetConnectionsStravaRides
        | GetHistoryRoutes
        | GetHistoryRoutesRouteIdRides
        | GetHistoryStravaRides
        | GetHistoryStravaRidesActivityId
        | GetIntegrationsStravaAuthorize
        | GetIntegrationsStravaCallback
        | GetIntegrationsStravaDone
        | PatchHistoryStravaRidesActivityId
        | PostConnectionsStravaComplete
        | PostConnectionsStravaImports
        | PostConnectionsStravaStart
        | DeleteConnectionsStrava => strava::handle(c.load("loadStrava")?, op).await,
    }
}
