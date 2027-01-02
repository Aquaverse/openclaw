import Foundation

/// Upload only typed diagnostics. Never forward arbitrary message values, URLs,
/// metadata, stack traces or parse failures. The server counts source bytes.
enum UserLogPrivacy {
    static func project(_ input: Data, continuing: Bool) -> Data {
        var output = Data(repeating: 32, count: input.count)
        var start = input.startIndex
        for end in input.indices where input[end] == 10 {
            let offset = start - input.startIndex
            let length = end - start
            output[offset + length] = 10
            if length > 0 {
                // Continuations can start in a credential or in a split UTF-8 sequence.
                let summary = (offset == 0 && continuing) || length > 65536
                    ? "" : self.summary(input[start..<end])
                let safe = summary.isEmpty ? "[redacted]" : summary
                let bytes = safe.utf8.prefix(length)
                output.replaceSubrange(offset..<(offset + bytes.count), with: bytes)
            }
            start = end + 1
        }
        return output
    }

    // The matched text itself is exported. Only literals and bounded numeric
    // counters belong here, never an open-ended value or an arbitrary identifier.
    private static let metrics = try? NSRegularExpression(
        pattern: #"(?:^|[ ,])((?:elapsedMs|durationMs|durationSec|taskMs|queueWaitMs|writerExecutionMs|completionDelayMs|toolPreparationMs|statusCode|upstreamStatus|httpStatus|count|calls|files|bytes|inputTokens|outputTokens|cacheReadTokens)=[0-9]{1,9}|mcp=(?:skipped|enabled)|outcome=(?:none|blocked|needs_attention|no_change|completed)|pending=(?:true|false)|mode=(?:tree|files)|phase=runtime\.preclone)(?=$|[ ,])"#)
    private static let markers = try? NSRegularExpression(
        pattern: #"main-thread stall|connection failed|timeout|ECONNRESET|ETIMEDOUT|attachment_analysis_failed|too_many_parts|token_revoked|invalid_grant|cron-check|trace:mcp|session\.lifecycle\.mutate|plugin-generation|gateway|startup|Gmail|Slack|Google Sheets"#)

    private static func summary(_ line: Data) -> String {
        guard let raw = String(data: line, encoding: .utf8) else { return "" }
        let record = raw.hasPrefix("{") ? (try? JSONSerialization.jsonObject(with: line)) as? [String: Any] : nil
        let meta = record?["_meta"] as? [String: Any]
        let timestamp = record?["time"] as? String ?? raw
        var fields: [String] = []
        if let stamp = timestamp.prefixMatch(of: /\[?\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)?\]?/.asciiOnlyDigits()) {
            fields.append(String(stamp.output))
        }
        if let level = meta?["logLevelName"] as? String,
           ["TRACE", "DEBUG", "INFO", "WARN", "ERROR", "FATAL"].contains(level) {
            fields.append(level)
        }
        let message = record?["1"] as? String ?? record?["message"] as? String ?? record?["0"] as? String ?? raw
        let range = NSRange(message.startIndex..., in: message)
        for match in (self.markers?.matches(in: message, range: range) ?? []).prefix(12) {
            if let value = Range(match.range, in: message) {
                fields.append(String(message[value]))
            }
        }
        for match in (self.metrics?.matches(in: message, range: range) ?? []).prefix(24) {
            if let value = Range(match.range(at: 1), in: message) {
                fields.append(String(message[value]))
            }
        }
        if let metrics = record?["1"] as? [String: Any] {
            for key in ["elapsedMs", "queueWaitMs", "writerExecutionMs", "completionDelayMs", "durationMs", "statusCode"] {
                if let value = metrics[key] as? Int, (0...999999999).contains(value) {
                    fields.append("\(key)=\(value)")
                }
            }
        }
        return fields.joined(separator: " ")
    }
}
