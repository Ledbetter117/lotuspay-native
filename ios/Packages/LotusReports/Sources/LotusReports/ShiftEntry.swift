import Foundation
import PayCore

public enum ShiftEntry {
    public enum InvalidEligibleMinutes: LocalizedError {
        case invalid
        public var errorDescription: String? { "Enter 0–1,440 whole minutes as digits, or clear the field for the entire shift." }
    }

    public static func eligibleMinutes(_ raw: String) throws -> Int? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }
        guard text.utf8.count <= 4, text.utf8.allSatisfy({ (48...57).contains($0) }),
              let minutes = Int(text), (0...1440).contains(minutes) else { throw InvalidEligibleMinutes.invalid }
        return minutes
    }

    public static func nextBreak(for shift: PayShift) -> TimedBreak? {
        let total = shift.unpaidBreakMinutes
        guard (1...480).contains(total), let elapsed = try? PayCalendar.elapsedMinutes(shift), total <= elapsed else { return nil }
        let existing = (shift.timedBreaks ?? []).sorted { $0.offsetMinutes < $1.offsetMinutes }
        var cursor = 0, used = 0
        var gaps: [Range<Int>] = []
        for part in existing {
            guard (cursor...elapsed).contains(part.offsetMinutes),
                  part.minutes > 0, part.minutes <= elapsed - part.offsetMinutes,
                  part.minutes <= total - used else { return nil }
            if cursor < part.offsetMinutes { gaps.append(cursor..<part.offsetMinutes) }
            cursor = part.offsetMinutes + part.minutes
            used += part.minutes
        }
        if cursor < elapsed { gaps.append(cursor..<elapsed) }
        guard used < total, let gap = gaps.first else { return nil }
        return TimedBreak(offsetMinutes: gap.lowerBound, minutes: min(total - used, gap.count))
    }
}
