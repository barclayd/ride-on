import Services
import PreferencesUI
import SwiftUI

/// Safari shares the app bundle but keeps its own sign-in and push registration.
struct AppPreferences: View {
    @State private var showingSafari = false

    var body: some View {
        PreferencesView { showingSafari = true }
            .sheet(isPresented: $showingSafari) {
                #if os(macOS)
                VStack(spacing: 0) {
                    SettingsWindow()
                    Divider()
                    Button("Done") { showingSafari = false }
                        .keyboardShortcut(.defaultAction)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                        .padding()
                }
                .frame(width: 720, height: 540)
                #else
                NavigationStack {
                    SafariSetup()
                        .navigationTitle("Safari Extension")
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) {
                                Button("Done") { showingSafari = false }
                            }
                        }
                }
                #endif
            }
    }
}

#if os(iOS)
private struct SafariSetup: View {
    @Environment(\.scenePhase) private var scenePhase
    @State private var notifications = PushNotifications.shared

    var body: some View {
        Form {
            Section("Ride On for Safari") {
                Label("Open Settings → Apps → Safari → Extensions and turn on Ride On.", systemImage: "1.circle.fill")
                Label("In Safari, open Ride On from the extensions menu and sign in. Allow access to cycle.travel and api.ride-on.cc.", systemImage: "2.circle.fill")
                Link("Open cycle.travel journeys", destination: URL(string: "https://cycle.travel/user/journeys")!)
            }
            Section("Ride notifications") {
                Text(notifications.message).foregroundStyle(.secondary)
                if !notifications.ready {
                    Button("Enable notifications") { Task { await notifications.enable() } }
                }
                if notifications.optedIn || notifications.ready {
                    Button("Turn off on this device") { Task { await notifications.disable() } }
                }
            }
            .disabled(FixtureWorld.isEnabled || notifications.busy)
        }
        .task(id: scenePhase) {
            if scenePhase == .active, !FixtureWorld.isEnabled { await notifications.refresh() }
        }
    }
}
#endif
