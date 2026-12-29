use matchit::Router;
use std::sync::LazyLock;

macro_rules! routes {
    ($($variant:ident => $spec:literal),* $(,)?) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum Operation { $($variant,)* }
        pub const ROUTES: &[(&str,Operation)] = &[$(($spec,Operation::$variant),)*];
    }
}

routes! {
    DeleteAuthApiKeysId => "DELETE /auth/api-keys/{id}",
    DeleteConnectionsStrava => "DELETE /connections/strava",
    DeletePushDevicesId => "DELETE /push-devices/{id}",
    DeleteRidesId => "DELETE /rides/{id}",
    DeleteRoutePlansRouteId => "DELETE /route-plans/{routeId}",
    DeleteRoutesId => "DELETE /routes/{id}",
    DeleteTrackedRidesId => "DELETE /tracked-rides/{id}",
    DeleteUsersMePause => "DELETE /users/me/pause",
    GetWellKnownAppleAppSiteAssociation => "GET /.well-known/apple-app-site-association",
    GetWellKnownOauthAuthorizationServerApiAuth => "GET /.well-known/oauth-authorization-server/api/auth",
    GetWellKnownOauthProtectedResource => "GET /.well-known/oauth-protected-resource",
    GetWellKnownOauthProtectedResourceMcp => "GET /.well-known/oauth-protected-resource/mcp",
    GetApiAuthWellKnownOauthAuthorizationServer => "GET /api/auth/.well-known/oauth-authorization-server",
    GetApiAuthError => "GET /api/auth/error",
    GetAuthAgents => "GET /auth/agents",
    GetAuthAgentsConnections => "GET /auth/agents/connections",
    GetAuthAgentsConsent => "GET /auth/agents/consent",
    GetAuthAgentsKey => "GET /auth/agents/key",
    GetAuthAgentsPageJs => "GET /auth/agents/page.js",
    GetAuthAgentsSignIn => "GET /auth/agents/sign-in",
    GetAuthApiKeys => "GET /auth/api-keys",
    GetAuthBrowserAuthorize => "GET /auth/browser/authorize",
    GetAuthBrowserComplete => "GET /auth/browser/complete",
    GetAuthBrowserDone => "GET /auth/browser/done",
    GetAuthMe => "GET /auth/me",
    GetAuthProviders => "GET /auth/providers",
    GetConnectionsStrava => "GET /connections/strava",
    GetConnectionsStravaImports => "GET /connections/strava/imports",
    GetConnectionsStravaRides => "GET /connections/strava/rides",
    GetHealth => "GET /health",
    GetHistoryRoutes => "GET /history/routes",
    GetHistoryRoutesRouteIdRides => "GET /history/routes/{routeId}/rides",
    GetHistoryStravaRides => "GET /history/strava-rides",
    GetHistoryStravaRidesActivityId => "GET /history/strava-rides/{activityId}",
    GetIntegrationsStravaAuthorize => "GET /integrations/strava/authorize",
    GetIntegrationsStravaCallback => "GET /integrations/strava/callback",
    GetIntegrationsStravaDone => "GET /integrations/strava/done",
    GetNotificationsOpen => "GET /notifications/open",
    GetNotificationsPageJs => "GET /notifications/page.js",
    GetPushDevices => "GET /push-devices",
    GetPushDevicesConfig => "GET /push-devices/config",
    GetRecommendationsId => "GET /recommendations/{id}",
    GetRides => "GET /rides",
    GetRidesId => "GET /rides/{id}",
    GetRidesIdWeather => "GET /rides/{id}/weather",
    GetRoutePlans => "GET /route-plans",
    GetRouteSelection => "GET /route-selection",
    GetRouteSources => "GET /route-sources",
    GetRoutes => "GET /routes",
    GetRoutesId => "GET /routes/{id}",
    GetRoutesIdElevation => "GET /routes/{id}/elevation",
    GetRoutesIdGeometry => "GET /routes/{id}/geometry",
    GetRoutesIdGpx => "GET /routes/{id}/gpx",
    GetRoutesIdSurface => "GET /routes/{id}/surface",
    GetTrackedRides => "GET /tracked-rides",
    GetTrackedRidesId => "GET /tracked-rides/{id}",
    GetTrackedRidesIdAssessments => "GET /tracked-rides/{id}/assessments",
    GetTrackedRidesIdNotifications => "GET /tracked-rides/{id}/notifications",
    GetUsersMe => "GET /users/me",
    GetUsersMeLearning => "GET /users/me/learning",
    GetWeatherProviders => "GET /weather-providers",
    PatchHistoryStravaRidesActivityId => "PATCH /history/strava-rides/{activityId}",
    PatchPushDevicesId => "PATCH /push-devices/{id}",
    PatchRidesId => "PATCH /rides/{id}",
    PatchTrackedRidesId => "PATCH /tracked-rides/{id}",
    PatchUsersMe => "PATCH /users/me",
    PatchUsersMeLearning => "PATCH /users/me/learning",
    PostAgentV1Tool => "POST /agent/v1/{operation}",
    PostAuthAgentsRevoke => "POST /auth/agents/revoke",
    PostAuthApiKeyRequests => "POST /auth/api-key-requests",
    PostAuthApiKeyRequestsDecision => "POST /auth/api-key-requests/decision",
    PostAuthApiKeyRequestsStatus => "POST /auth/api-key-requests/status",
    PostAuthApiKeys => "POST /auth/api-keys",
    PostAuthBrowserExchange => "POST /auth/browser/exchange",
    PostAuthBrowserStart => "POST /auth/browser/start",
    PostConnectionsStravaComplete => "POST /connections/strava/complete",
    PostConnectionsStravaImports => "POST /connections/strava/imports",
    PostConnectionsStravaStart => "POST /connections/strava/start",
    PostGroundAssessment => "POST /ground-assessment",
    PostGroundEvidence => "POST /ground-evidence",
    PostRecommendations => "POST /recommendations",
    PostRecommendationsNextWindows => "POST /recommendations/next-windows",
    PostRecommendationsRoadConditions => "POST /recommendations/road-conditions",
    PostRides => "POST /rides",
    PostRidesSummaries => "POST /rides/summaries",
    PostRouteImports => "POST /route-imports",
    PostRoutes => "POST /routes",
    PostTrackedRides => "POST /tracked-rides",
    PostTrackedRidesIdRefresh => "POST /tracked-rides/{id}/refresh",
    PostUsers => "POST /users",
    PutPushDevicesId => "PUT /push-devices/{id}",
    PutRidesIdExperience => "PUT /rides/{id}/experience",
    PutRidesIdGeometry => "PUT /rides/{id}/geometry",
    PutRoutePlansRouteId => "PUT /route-plans/{routeId}",
    PutRouteSelection => "PUT /route-selection",
    PutRoutesIdGeometry => "PUT /routes/{id}/geometry",
    PutUsersMePause => "PUT /users/me/pause",
}

static TABLE: LazyLock<Router<Operation>> = LazyLock::new(|| {
    let mut table = Router::new();
    for &(spec, op) in ROUTES {
        table.insert(spec, op).expect("unique route");
    }
    table
});

pub fn find(key: &str) -> Option<(Operation, Option<(&str, &str)>)> {
    let hit = TABLE.at(key).ok()?;
    Some((*hit.value, hit.params.iter().next()))
}

// Preserve the production authentication precedence even on unknown methods
// and malformed URLs below a private route.
pub fn private(path: &str) -> bool {
    matches!(
        path,
        "/route-sources"
            | "/route-imports"
            | "/route-selection"
            | "/weather-providers"
            | "/ground-evidence"
            | "/ground-assessment"
    ) || [
        "/history",
        "/connections/strava",
        "/push-devices",
        "/tracked-rides",
        "/rides",
        "/routes",
        "/route-plans",
        "/recommendations",
        "/users",
    ]
    .iter()
    .any(|prefix| {
        path.strip_prefix(prefix)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coverage() {
        let coverage: serde_json::Value =
            serde_json::from_str(include_str!("../../contracts/coverage.json")).unwrap();
        let mut expected = ["documented", "existingHandlers"]
            .iter()
            .flat_map(|name| coverage[name].as_array().unwrap())
            .map(|spec| spec.as_str().unwrap())
            .collect::<Vec<_>>();
        expected.sort_unstable();
        assert_eq!(expected, ROUTES.iter().map(|row| row.0).collect::<Vec<_>>());
        for &(spec, expected) in ROUTES {
            assert_eq!(find(spec).unwrap().0, expected);
        }
        assert_eq!(
            find("GET /routes/abc/geometry").unwrap().1,
            Some(("id", "abc"))
        );
        assert!(find("GET /routes/abc/extra").is_none());
        assert!(find("POST /routes/abc").is_none());
    }

    #[test]
    fn paths_are_segment_bounded() {
        assert!(private("/users/me"));
        assert!(private("/routes"));
        assert!(private("/routes/not-a-uuid"));
        assert!(!private("/routes-public"));
        assert!(!private("/agent/v1/add_route"));
        assert!(!private("/health"));
    }
}
