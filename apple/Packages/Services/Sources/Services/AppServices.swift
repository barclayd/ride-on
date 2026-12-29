import Domain
import PlatformServices
import Networking
import Foundation

/// Platform services injected via the SwiftUI environment. Account connections
/// and route imports use the signed-in Ride On API.
public struct AppServices: Sendable {
    public var weather: any WeatherProviding
    public var eta: any ETAProviding
    public var location: any LocationProviding
    public var health: any HealthStoreProviding
    public var elevation: any ElevationClient

    public init(
        weather: any WeatherProviding,
        eta: any ETAProviding,
        location: any LocationProviding,
        health: any HealthStoreProviding,
        elevation: any ElevationClient
    ) {
        self.weather = weather
        self.eta = eta
        self.location = location
        self.health = health
        self.elevation = elevation
    }

    public static let fixtures = AppServices(
        weather: FixtureWeatherProvider(),
        eta: FixtureETAProvider(),
        location: FixtureLocationProvider(),
        health: FixtureHealthStore(),
        elevation: FixtureElevationClient()
    )

    /// Phase 6: every service now has a real implementation. Health stays
    /// fixture-backed on macOS — HealthKit is iOS-only, Mac gets ride
    /// history via CloudKit sync of what iOS wrote (RideOn-macOS.entitlements).
    public static let live = AppServices(
        weather: LiveWeatherProvider(),
        eta: LiveETAProvider(),
        location: LiveLocationProvider(),
        health: Self.liveHealthStore,
        elevation: LiveOpenMeteoElevationClient()
    )

    private static var liveHealthStore: any HealthStoreProviding {
        #if os(iOS)
        LiveHealthKitStore()
        #else
        FixtureHealthStore()
        #endif
    }
}
