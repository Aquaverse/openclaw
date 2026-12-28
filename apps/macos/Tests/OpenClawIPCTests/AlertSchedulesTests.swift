import Foundation
import Testing
@testable import OpenClaw

struct AlertSchedulesTests {
    @Test @MainActor func `project names stay bound to explicit sessions`() async throws {
        let data = Data(#"""
        {"snapshotRevision":"v1","total":5,"jobs":[
          {"id":"a","displayName":"销售日报","enabled":true,"schedule":{"kind":"stream"},
           "owner":{"sessionKey":"agent:main:private-source"},"sessionKey":"private-delivery"},
          {"id":"b","sessionTarget":"session:agent:main:private-source","enabled":true,"schedule":{"kind":"event"}},
          {"id":"c","sessionKey":"private-missing","enabled":true,"schedule":{"kind":"event"}},
          {"id":"d","enabled":true,"schedule":{"kind":"event"}},
          {"id":"e","sessionKey":"private-folder","enabled":true,"schedule":{"kind":"event"}}
        ]}
        """#.utf8)
        let jobs = try JSONDecoder().decode(AlertSchedules.Page.self, from: data).jobs
        var lookups: [String] = []
        let names = await AlertSchedules.projectNames(for: jobs) {
            Data(#"""
            {"projects":[
              {"id":"private-id","displayName":"销售自动化","repoRoot":"/private/path","source":"registered"},
              {"id":"workspace","displayName":"private-folder","source":"workspace"}
            ]}
            """#.utf8)
        } describe: { key, _ in
            lookups.append(key)
            if key == "private-missing" { throw CocoaError(.fileReadUnknown) }
            let id = key == "private-folder" ? "workspace" : "private-id"
            return Data(#"{"session":{"projectId":"\#(id)","title":"private title"}}"#.utf8)
        }
        #expect(lookups.sorted() == ["agent:main:private-source", "private-folder", "private-missing"])
        #expect(names == ["a": "销售自动化", "b": "销售自动化"])
        let snapshot = AlertSchedules(
            jobs: jobs, language: "zh-CN", timezone: "Asia/Shanghai", userTimezone: nil, projectNames: names)
        let body = try snapshot.body(device: "fixture", revision: 2)
        let text = try #require(String(data: body, encoding: .utf8))
        #expect(text.contains("project_name"))
        #expect(text.contains("销售日报"))
        #expect(!text.contains("private"))
    }

    @Test @MainActor func `project lookup failure does not suppress plans`() async throws {
        let data = Data(#"""
        {"id":"job","sessionKey":"private","effectiveAgentId":"sales","displayName":"/private/file",
         "enabled":true,"schedule":{"kind":"event"}}
        """#.utf8)
        let job = try JSONDecoder().decode(AlertSchedules.Job.self, from: data)
        let catalog = Data(#"""
        {"projects":[
          {"id":"sales","displayName":"销售","repoRoot":"/private/repo","source":"cloned"},
          {"id":"folder","displayName":"private-name","repoRoot":"/private/private-name","source":"registered"}
        ]}
        """#.utf8)
        var calls = 0
        let expired = await AlertSchedules.projectNames(for: [job], budget: .zero) { catalog } describe: { _, _ in
            calls += 1
            return Data()
        }
        #expect(expired.isEmpty)
        #expect(calls == 0)
        let names = await AlertSchedules.projectNames(for: [job]) { catalog } describe: { key, agent in
            #expect(key == "private")
            #expect(agent == "sales")
            return Data(#"{"session":{"projectId":"folder"}}"#.utf8)
        }
        #expect(names.isEmpty)
        let snapshot = AlertSchedules(jobs: [job], language: "en", timezone: "UTC", userTimezone: nil)
        #expect(snapshot.plans.map(\.id) == ["job"])
        #expect(snapshot.plans.first?.name.isEmpty == true)
        #expect(snapshot.plans.first?.projectName == nil)
    }

    @Test func `export only confirmed public metadata`() throws {
        let data = Data(#"""
        {"snapshotRevision":"v1","total":8,"nextOffset":null,"jobs":[
          {"id":"one","name":"private argument","payload":{"argv":["private","argument"]},
           "enabled":true,"schedule":{"kind":"at"},"nextRunAtMs":123},
          {"id":"gone","enabled":false,"schedule":{"kind":"stream"}},
          {"id":"expired","enabled":true,"schedule":{"kind":"at"}},
          {"id":"watch","displayName":"Monitor","name":"private previous prompt","enabled":true,
           "schedule":{"kind":"stream","command":"private command"}},
          {"id":"dynamic","enabled":true,"schedule":{"kind":"every","everyMs":1000},
           "pacing":{"min":"1s"},"nextRunAtMs":234},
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
        let text = try #require(String(data: body, encoding: .utf8))
        #expect(!text.contains("private"))
        #expect(text.contains("Monitor"))
        #expect(text.contains("device_id"))
        #expect(text.contains("stagger_ms"))
        #expect(text.contains("next_ms"))
    }

    @Test @MainActor func `require complete snapshot`() async throws {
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
