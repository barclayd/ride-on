import Foundation
import XCTest

final class SafariBundleTests: XCTestCase {
    func testSafariIsEmbeddedWithTheCurrentAPIAndNativeHandler() throws {
        let app = Bundle.main
        let plugins = try XCTUnwrap(app.builtInPlugInsURL)
        let safari = try XCTUnwrap(Bundle(url: plugins.appendingPathComponent("RideOnExtension.appex")))
        XCTAssertEqual(safari.bundleIdentifier, "com.danbarclay.rideon.Extension")
        for key in ["CFBundleVersion", "CFBundleShortVersionString", "RideOnKeychainGroup"] {
            let expected = try XCTUnwrap(app.object(forInfoDictionaryKey: key) as? String)
            XCTAssertEqual(safari.object(forInfoDictionaryKey: key) as? String, expected)
        }
        let info = try XCTUnwrap(safari.infoDictionary?["NSExtension"] as? [String: Any])
        XCTAssertEqual(info["NSExtensionPointIdentifier"] as? String, "com.apple.Safari.web-extension")
        let url = try XCTUnwrap(safari.url(forResource: "manifest", withExtension: "json"))
        let manifest = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let hosts = try XCTUnwrap(manifest["host_permissions"] as? [String])
        XCTAssertTrue(hosts.contains("https://api.ride-on.cc/*"))
        XCTAssertTrue(hosts.contains("https://cycle.travel/*"))
        let permissions = try XCTUnwrap(manifest["permissions"] as? [String])
        XCTAssertTrue(permissions.contains("nativeMessaging"))
    }
}
