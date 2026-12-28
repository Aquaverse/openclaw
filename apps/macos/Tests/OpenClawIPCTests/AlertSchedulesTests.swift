import Foundation
import Testing
@testable import OpenClaw

struct AlertSchedulesTests {
    @Test func exportOnlyConfirmedPublicMetadata() throws {
        let data = Data(#"""
        {"snapshotRevision":"v1","total":8,"nextOffset":null,"jobs":[
          {"id":"one","name":"private argument","payload":{"argv":["private","argument"]},"enabled":true,"schedule":{"kind":"at"},"nextRunAtMs":123},
          {"id":"gone","enabled":false,"schedule":{"kind":"stream"}},
          {"id":"expired","enabled":true,"schedule":{"kind":"at"}},
          {"id":"watch","displayName":"Monitor","name":"private previous prompt","enabled":true,"schedule":{"kind":"stream","command":"private command"}},
          {"id":"dynamic","enabled":true,"schedule":{"kind":"every","everyMs":1000},"pacing":{"min":"1s"},"nextRunAtMs":234},
          {"id":"listener","enabled":true,"schedule":{"kind":"event","options":{"source":"private source"}}},
          {"id":"exit","name":"private script","enabled":true,"schedule":{"kind":"on-exit","command":"private script"}},
          {"id":"fixed","name":"private…","enabled":true,"schedule":{"kind":"cron","expr":"0 9 * * *","staggerMs":1234},
           "nextRunAtMs":345,"payload":{"message":"private prompt"},"activeHours":{"start":"09:00","end":"18:00"}}
        ]}
        """#.utf8)
        let page = try JSONDecoder().decode(AlertSchedules.Page.self, from: data)
        let snapshot = AlertSchedules(
            jobs: page.jobs, language: "zh-CN", timezone: "Asia/Shanghai", userTimezone: " Europe/Berlin ")
        #expect(snapshot.plans.map(\.id) == ["dynamic", "exit", "fixed", "listener", "one", "watch"])
        #expect(snapshot.plans.first?.everyMs == nil)
        #expect(snapshot.plans.first?.nextMs == 234)
        #expect(snapshot.plans[2].activeHours?.timezone == "Europe/Berlin")
        let fallback = AlertSchedules(jobs: page.jobs, language: "en", timezone: "UTC", userTimezone: "")
        #expect(fallback.plans[2].activeHours?.timezone == "UTC")
        let body = try snapshot.body(device: "fixture", revision: 1)
        let text = String(decoding: body, as: UTF8.self)
        #expect(!text.contains("private"))
        #expect(text.contains("Monitor"))
        #expect(text.contains("device_id"))
        #expect(text.contains("stagger_ms"))
        #expect(text.contains("next_ms"))
    }

    @Test @MainActor func requireCompleteSnapshot() async throws {
        func page(_ offset: Int, revision: String) -> Data {
            Data("""
            {"snapshotRevision":"\(revision)","total":2,"nextOffset":\(offset == 0 ? "1" : "null"),
             "jobs":[{"id":"\(offset)","enabled":true,"schedule":{"kind":"stream"}}]}
            """.utf8)
        }
        let jobs = try await AlertSchedules.readJobs { page($0, revision: "stable") }
        #expect(jobs.map(\.id) == ["0", "1"])
        await #expect(throws: CocoaError.self) {
            try await AlertSchedules.readJobs { page($0, revision: String($0)) }
        }
        await #expect(throws: CocoaError.self) {
            try await AlertSchedules.readJobs { _ in page(0, revision: "stable") }
        }
    }
}
