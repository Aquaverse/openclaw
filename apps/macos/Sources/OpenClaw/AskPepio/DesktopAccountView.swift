import AppKit
import SwiftUI

@MainActor
struct AskPepioSignInApp: App {
    var body: some Scene {
        Window("AskPepio", id: "account-login") {
            AskPepioSignInView()
        }
        .windowResizability(.contentSize)
    }
}

enum AskPepioLoginCode {
    static func normalize(_ input: String) -> String {
        String(input.unicodeScalars.filter {
            !$0.properties.isWhitespace && !$0.properties.isDefaultIgnorableCodePoint &&
                $0.properties.generalCategory != .format && $0.properties.generalCategory != .control
        })
    }
}

private struct AskPepioSignInView: View {
    @State private var email = ""
    @State private var code = ""
    @State private var organizations: [AskPepioAccounts.Organization] = []
    @State private var ticket = ""
    @State private var confirmed: AskPepioAccounts.Organization?
    @State private var challenge: UUID?
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(AskPepioAccountText.string("Sign in to AskPepio")).font(.title2.bold())
            TextField(AskPepioAccountText.string("Email"), text: self.$email)
                .textContentType(.emailAddress)
                .disabled(self.challenge != nil)
                .onChange(of: self.email) { _, _ in
                    self.confirmed = nil
                    self.organizations = []
                    self.ticket = ""
                    self.error = nil
                }
            if !self.organizations.isEmpty {
                Picker(AskPepioAccountText.string("Organization"), selection: self.$ticket) {
                    Text(AskPepioAccountText.string("Choose an organization")).tag("")
                    ForEach(self.organizations, id: \.ticket) { org in
                        if let ticket = org.ticket {
                            Text(verbatim: org.name).tag(ticket)
                        }
                    }
                }
            }
            if self.challenge != nil {
                if let org = self.confirmed {
                    LabeledContent(AskPepioAccountText.string("Organization")) {
                        Text(verbatim: org.name)
                            .fontWeight(.medium)
                            .help(org.orgId?.uuidString ?? org.name)
                    }
                }
                Text(AskPepioAccountText.string("We sent a code to your email."))
                if !self.organizations.isEmpty {
                    Text(AskPepioAccountText.string("Choose your organization, then enter the code."))
                        .foregroundStyle(.secondary)
                }
                SecureField(AskPepioAccountText.string("Six-digit code"), text: Binding(
                    get: { self.code },
                    set: { self.code = AskPepioLoginCode.normalize($0) }))
                Button(AskPepioAccountText.string("Change email or request a new code")) {
                    self.challenge = nil
                    self.confirmed = nil
                    self.organizations = []
                    self.ticket = ""
                    self.code = ""
                    self.error = nil
                }
            }
            if let error { Text(error).foregroundStyle(.red).textSelection(.enabled) }
            HStack {
                if self.busy { ProgressView().controlSize(.small) }
                Spacer()
                Button(self.challenge == nil ? AskPepioAccountText.string("Send code") : AskPepioAccountText.string("Sign in")) {
                    self.submit()
                }
                .keyboardShortcut(.defaultAction)
                .disabled(self.email.isEmpty || (!self.organizations.isEmpty && self.ticket.isEmpty) ||
                    (self.challenge != nil && self.code.wholeMatch(of: /[0-9]{6}/) == nil))
            }
        }
        .disabled(self.busy)
        .textFieldStyle(.roundedBorder)
        .padding(24)
        .frame(width: 380)
        .onAppear { NSApp.activate(ignoringOtherApps: true) }
    }

    private func submit() {
        guard !self.busy else { return }
        self.busy = true
        self.error = nil
        Task { @MainActor in
            defer { self.busy = false }
            var stage = self.challenge == nil ? "code" : "verify"
            do {
                let client = try AskPepioAccounts()
                if let challenge {
                    let login = try await client.login(
                        challenge: challenge, code: self.code, ticket: self.ticket.isEmpty ? nil : self.ticket)
                    self.challenge = nil
                    self.confirmed = nil
                    self.organizations = []
                    self.ticket = ""
                    self.code = ""
                    stage = "workspace"
                    try await DesktopAccount.signIn(login)
                    stage = "reopen"
                    try DesktopAccount.reopenAfterExit()
                    NSApp.terminate(nil)
                } else {
                    let result = try await client.requestCode(
                        email: self.email.trimmingCharacters(in: .whitespacesAndNewlines),
                        ticket: self.ticket.isEmpty ? nil : self.ticket)
                    if let options = result.organizations, options.count > 1 {
                        guard options.allSatisfy({ $0.ticket?.isEmpty == false }) else {
                            throw AskPepioAccounts.Failure.transport
                        }
                        self.organizations = options
                        self.ticket = ""
                        // Legacy services wait for the choice before issuing the challenge.
                        self.challenge = result.challengeId
                    } else if let id = result.challengeId {
                        self.confirmed = result.confirmedOrganization ??
                            self.organizations.first { $0.ticket == self.ticket }
                        self.organizations = []
                        self.ticket = ""
                        self.challenge = id
                    } else {
                        throw AskPepioAccounts.Failure.transport
                    }
                }
            } catch {
                let failure = error as NSError
                traceLog("[account] sign-in failed stage=\(stage) domain=\(failure.domain) code=\(failure.code)")
                self.error = AskPepioAccounts.message(for: error)
            }
        }
    }
}

struct AskPepioAccountSettings: View {
    @State private var email = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        Section(AskPepioAccountText.string("AskPepio account")) {
            if self.email.isEmpty {
                Button(AskPepioAccountText.string("Sign in with an email code")) { AskPepioLoginWindow.shared.show() }
            } else {
                Text(self.email)
                HStack {
                    Button(AskPepioAccountText.string("Switch accounts")) { self.finish() }
                    Button(AskPepioAccountText.string("Sign out")) { self.finish() }
                    if self.busy { ProgressView().controlSize(.small) }
                }
                .disabled(self.busy)
            }
            if let error { Text(error).foregroundStyle(.red) }
        }
        .onAppear { self.email = (try? DesktopAccount.session()?.email) ?? "" }
    }

    private func finish() {
        guard !self.busy else { return }
        self.busy = true
        Task { @MainActor in
            defer { self.busy = false }
            do {
                try await DesktopAccount.signOutAndReturnToLogin()
            } catch {
                self.error = AskPepioAccounts.message(for: error)
            }
        }
    }
}

extension AskPepioAccounts {
    static func message(for error: Error) -> String {
        switch error {
        case Failure.rejected(401): AskPepioAccountText.string("The code is incorrect or has expired. Request a new code.")
        case Failure.rejected(403): AskPepioAccountText.string("This email does not have sign-in access. Check the address or contact your administrator.")
        case Failure.rejected(422): AskPepioAccountText.string("Check the email address and verification code.")
        case Failure.rejected(429): AskPepioAccountText.string("Too many requests. Try again later.")
        case Failure.rejected(503): AskPepioAccountText.string("The account service is temporarily unavailable. Request a new code later or contact your administrator.")
        case is DesktopAccount.Failure: error.localizedDescription
        default: AskPepioAccountText.string("Could not complete sign-in. Check your connection and try again.")
        }
    }
}

@MainActor
final class AskPepioLoginWindow {
    static let shared = AskPepioLoginWindow()
    private var window: NSWindow?
    private var source: DispatchSourceFileSystemObject?
    private var heartbeat: Task<Void, Never>?

    func show() {
        if self.window == nil {
            let window = NSWindow(contentViewController: NSHostingController(rootView: AskPepioSignInView()))
            window.title = "AskPepio"
            window.isReleasedWhenClosed = false
            window.center()
            self.window = window
        }
        NSApp.activate(ignoringOtherApps: true)
        self.window?.makeKeyAndOrderFront(nil)
    }

    func observeRequests() {
        UserLogUpload.shared.start()
        self.heartbeat?.cancel()
        self.heartbeat = Task { await EnterpriseInstance.observe() }
        let directory = DesktopAccount.loginDirectory(.current)
        let descriptor = open(directory.path, O_EVTONLY)
        guard descriptor >= 0 else { return }
        let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: descriptor, eventMask: .write, queue: .main)
        let receive = { @MainActor [weak self] in
            if DesktopAccount.requiresSignIn(in: directory) {
                Task { @MainActor in
                    do {
                        try await DesktopAccount.signOutAndReturnToLogin()
                    } catch {
                        NSAlert(error: error).runModal()
                    }
                }
                return
            }
            let request = directory.appendingPathComponent("request-login")
            if (try? FileManager.default.removeItem(at: request)) != nil,
               (try? DesktopAccount.session()) == nil {
                self?.show()
            }
        }
        source.setEventHandler { receive() }
        source.setCancelHandler { close(descriptor) }
        self.source = source
        source.resume()
        receive()
    }
}
