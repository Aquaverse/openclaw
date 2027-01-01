import AppKit

/// One schedule per upload worker. A wake during a batch queues one check
/// without cancelling an in-flight request or restarting from its checkpoint.
@MainActor
final class UserLogUploadSchedule {
    private let center: NotificationCenter
    private let observer: NSObjectProtocol
    private let signals = AsyncStream<Bool>.makeStream(bufferingPolicy: .bufferingOldest(1))

    init(center: NotificationCenter) {
        self.center = center
        let signal = self.signals.continuation
        self.observer = center.addObserver(
            forName: NSWorkspace.didWakeNotification, object: nil, queue: nil)
        { _ in
            signal.yield(true)
        }
    }

    func stop() {
        self.center.removeObserver(self.observer)
        self.signals.continuation.finish()
    }

    /// True for a system wake, false for the normal interval or worker cancellation.
    func wait(interval: Duration = .seconds(300)) async -> Bool {
        let timer = Task { [signal = self.signals.continuation] in
            try await Task.sleep(for: interval)
            try Task.checkCancellation()
            signal.yield(false)
        }
        defer { timer.cancel() }
        var iterator = self.signals.stream.makeAsyncIterator()
        return await iterator.next() ?? false
    }
}
