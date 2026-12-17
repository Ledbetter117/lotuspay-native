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

    /// Returns true only when this shift crosses or touches a DST transition/fold in `timeZone`
    /// and therefore needs an explicit `timeZoneID` instead of plain portable wall-clock timing.
    public static func requiresTimeZone(date: String, startTime: String, endTime: String, in timeZone: TimeZone = .current) -> Bool {
        guard PayCalendar.dayNumber(date) != nil,
              let start = PayCalendar.clockMinutes(startTime),
              let end = PayCalendar.clockMinutes(endTime, allow2400: true) else { return false }
        let wallDuration = end > start ? end - start : 1440 + end - start
        let probe = PayShift(id: "tz-probe", jobId: "j", date: date, startTime: startTime, endTime: endTime, timeZoneID: timeZone.identifier)
        guard let elapsed = try? PayCalendar.elapsedMinutes(probe) else { return true }
        return elapsed != wallDuration
    }

    /// Keeps `timeZoneID`, `startFold`/`endFold`, and `dstAdjustmentMinutes` mutually consistent so hidden state never blocks Save.
    public static func normalizeTiming(_ shift: inout PayShift, userPinnedTimeZone: Bool, in timeZone: TimeZone = .current) {
        if let rawZone = shift.timeZoneID {
            let trimmed = rawZone.trimmingCharacters(in: .whitespacesAndNewlines)
            shift.timeZoneID = trimmed.isEmpty ? nil : trimmed
        }
        if shift.dstAdjustmentMinutes == 0 {
            shift.dstAdjustmentMinutes = nil
        }
        if !userPinnedTimeZone && shift.dstAdjustmentMinutes == nil {
            if requiresTimeZone(date: shift.date, startTime: shift.startTime, endTime: shift.endTime, in: timeZone) {
                shift.timeZoneID = timeZone.identifier
            } else {
                shift.timeZoneID = nil
            }
        }
        if shift.timeZoneID == nil {
            shift.startFold = nil
            shift.endFold = nil
        } else {
            shift.dstAdjustmentMinutes = nil
        }
    }

    public static func tagProblem(_ tag: PayTag) -> String? {
        let key = tag.tagKey.trimmingCharacters(in: .whitespacesAndNewlines)
        if key.isEmpty { return "Enter a marker name, or remove blank shift markers before saving." }
        if tag.tagKey.utf16.count > 60 { return "Keep shift markers to 60 characters or fewer." }
        if RuleEntry.isReservedTagKey(key) { return "Choose a different shift marker name." }
        if tag.label.isEmpty || tag.label.utf16.count > 60 { return "Keep shift marker labels to 60 characters or fewer." }
        if let minutes = tag.minutes, !(0...1440).contains(minutes) {
            return "Enter 0–1,440 whole minutes for shift markers."
        }
        return nil
    }

    /// Validates a shift inline before writing to storage so UI typos never trigger storage-layer failures.
    public static func problem(_ shift: PayShift) -> String? {
        guard !shift.jobId.isEmpty else { return "Add a job before logging a shift." }
        guard PayCalendar.isPayrollDate(shift.date),
              PayCalendar.clockMinutes(shift.startTime) != nil,
              PayCalendar.clockMinutes(shift.endTime, allow2400: true) != nil else {
            return "Enter a valid shift date and 24-hour times (HH:mm)."
        }
        guard (0...480).contains(shift.unpaidBreakMinutes) else {
            return "Enter an unpaid break between 0 and 480 minutes."
        }
        guard ["worked", "scheduled", "cancelled"].contains(shift.status) else {
            return "Select a valid shift status."
        }
        guard (shift.notes?.utf16.count ?? 0) <= 300 else {
            return "Keep shift notes to 300 characters or fewer."
        }
        guard shift.tags.count <= 20 else {
            return "Add at most 20 markers to a shift."
        }
        for tag in shift.tags {
            if let issue = tagProblem(tag) { return issue }
        }
        if let timed = shift.timedBreaks, timed.count > 480 {
            return "Too many timed break entries."
        }
        do { try PayEngine.validateBreaks(shift) } catch { return error.localizedDescription }
        return nil
    }
}
