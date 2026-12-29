import Foundation
import Networking
import Testing

/// Opt in with the release from the API's OpenAPI document. Use the same
/// hostname and decoder as the app, without sending a rider's credentials.
struct LiveAPIContractTests {
    @Test(.enabled(if: ProcessInfo.processInfo.environment["EXPECTED_API_VERSION"] != nil))
    func deployedRelease() async throws {
        struct Health: Decodable { let ok: Bool; let version: String }
        let expected = try #require(ProcessInfo.processInfo.environment["EXPECTED_API_VERSION"])
        let health: Health = try await RideOnAPI.send("/health", auth: false)
        #expect(health.ok)
        #expect(health.version == expected)
    }
}
