import AppKit
import Testing
@testable import OpenClaw

@MainActor
struct UserLogUploadScheduleTests {
    @Test func wakeDuringUploadCoalescesAndDoesNotCarryOverToAnotherWorker() async {
        let center = NotificationCenter()
        let schedule = UserLogUploadSchedule(center: center)
        center.post(name: NSWorkspace.didWakeNotification, object: nil)
        center.post(name: NSWorkspace.didWakeNotification, object: nil)
        #expect(await schedule.wait(interval: .seconds(1)))
        #expect(!(await schedule.wait(interval: .milliseconds(10))))
        schedule.stop()

        center.post(name: NSWorkspace.didWakeNotification, object: nil)
        let next = UserLogUploadSchedule(center: center)
        defer { next.stop() }
        #expect(!(await next.wait(interval: .milliseconds(10))))
    }

    @Test func wakeInterruptsTheIntervalAndCancellationEndsTheWait() async throws {
        let center = NotificationCenter()
        let schedule = UserLogUploadSchedule(center: center)
        defer { schedule.stop() }
        let waiting = Task { await schedule.wait(interval: .seconds(2)) }
        try await Task.sleep(for: .milliseconds(20))
        center.post(name: NSWorkspace.didWakeNotification, object: nil)
        #expect(await waiting.value)

        let stopped = Task { await schedule.wait(interval: .seconds(2)) }
        try await Task.sleep(for: .milliseconds(20))
        stopped.cancel()
        #expect(!(await stopped.value))
    }
}
