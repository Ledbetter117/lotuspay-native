import Foundation
import PayCore

public enum RuleEntry {
    private static let reservedKeys: Set<String> = [
        "__proto__", "constructor", "prototype", "tostring", "valueof",
        "hasownproperty", "isprototypeof", "propertyisenumerable", "tolocalestring"
    ]

    public static func isReservedTagKey(_ key: String) -> Bool {
        reservedKeys.contains(key.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
    }

    public static func requiresTag(_ kind: String) -> Bool {
        ["tag_hourly", "tag_multiplier", "flat_shift"].contains(kind)
    }

    public static func changeKind(_ rule: inout PayRule, to kind: String) {
        guard rule.kind != kind else { return }
        rule.kind = kind
        rule.ratePerHour = nil
        rule.multiplier = nil
        rule.flatAmount = nil
        if !requiresTag(kind) { rule.tagKey = nil }
        rule.daysOfWeek = nil; rule.spanStartDay = nil; rule.spanEndDay = nil
        rule.windowStartMin = kind == "time_window" ? 1140 : nil
        rule.windowEndMin = kind == "time_window" ? 420 : nil
        rule.windowMode = nil
        rule.holidayDates = nil
    }

    private static func validMoney(_ text: String) -> Bool {
        text == text.trimmingCharacters(in: .whitespacesAndNewlines) && PayMoney.cents(text) != nil
    }

    private static func validMultiplier(_ text: String) -> Bool {
        text == text.trimmingCharacters(in: .whitespacesAndNewlines) && PayMoney.multiplierBps(text) != nil
    }

    public static func problem(_ rule: PayRule) -> String? {
        if !(1...80).contains(rule.id.utf16.count)
            || rule.id != rule.id.trimmingCharacters(in: .whitespacesAndNewlines)
            || isReservedTagKey(rule.id) {
            return "Invalid pay rule identifier."
        }
        let name = rule.name.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty { return "Name each pay rule." }
        if rule.name.utf16.count > 80 { return "Keep rule names to 80 characters or fewer." }
        if requiresTag(rule.kind) && (rule.tagKey ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return "Enter the shift tag that triggers \(name)."
        }
        if let tagKey = rule.tagKey {
            let trimmedTag = tagKey.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmedTag.isEmpty { return "Enter the shift tag that triggers \(name)." }
            if tagKey.utf16.count > 60 { return "Keep shift tags to 60 characters or fewer." }
            if isReservedTagKey(trimmedTag) { return "Choose a different shift tag for \(name)." }
        }
        switch rule.kind {
        case "flat_shift":
            guard let flat = rule.flatAmount, validMoney(flat) else {
                return "Enter the flat dollar amount for \(name)."
            }
        case "tag_multiplier":
            guard let mult = rule.multiplier, validMultiplier(mult) else {
                return "Enter the total multiplier for \(name)."
            }
        case "time_window", "holiday_date":
            if let mult = rule.multiplier {
                guard validMultiplier(mult) else { return "Enter the total multiplier for \(name)." }
            } else {
                guard let rate = rule.ratePerHour, validMoney(rate) else {
                    return "Enter the hourly premium for \(name)."
                }
            }
            if rule.kind == "holiday_date", (rule.holidayDates ?? []).isEmpty {
                return "Enter at least one holiday date (YYYY-MM-DD) for \(name)."
            }
            if rule.kind == "time_window", rule.windowStartMin == nil || rule.windowEndMin == nil {
                return "Set both times for \(name)."
            }
        case "tag_hourly":
            guard let rate = rule.ratePerHour, validMoney(rate) else {
                return "Enter the hourly premium for \(name)."
            }
        default:
            return "Select a supported rule for \(name)."
        }
        if let rate = rule.ratePerHour, !validMoney(rate) { return "Enter a valid hourly premium for \(name)." }
        if let flat = rule.flatAmount, !validMoney(flat) { return "Enter a valid flat dollar amount for \(name)." }
        if let mult = rule.multiplier, !validMultiplier(mult) { return "Enter a valid total multiplier for \(name)." }
        if let days = rule.daysOfWeek {
            if days.isEmpty { return "Select at least one day of the week for \(name)." }
            if days.count > 7 || Set(days).count != days.count || !days.allSatisfy({ (0...6).contains($0) }) {
                return "Choose valid days of the week for \(name)."
            }
        }
        if (rule.windowStartMin == nil) != (rule.windowEndMin == nil) {
            return "Set both window times for \(name)."
        }
        if let start = rule.windowStartMin, !(0...1439).contains(start) { return "Choose a valid window start time for \(name)." }
        if let end = rule.windowEndMin, !(0...1440).contains(end) { return "Choose a valid window end time for \(name)." }
        if (rule.spanStartDay == nil) != (rule.spanEndDay == nil) { return "Set both span weekdays for \(name)." }
        if let start = rule.spanStartDay, !(0...6).contains(start) { return "Choose valid span weekdays for \(name)." }
        if let end = rule.spanEndDay, !(0...6).contains(end) { return "Choose valid span weekdays for \(name)." }
        if let mode = rule.windowMode, !["exact_overlap", "majority_shift"].contains(mode) {
            return "Choose a valid window qualification mode for \(name)."
        }
        if let dates = rule.holidayDates {
            if dates.count > 60 { return "List at most 60 holiday dates for \(name)." }
            if !dates.allSatisfy(PayCalendar.isPayrollDate) {
                return "Enter valid holiday dates as YYYY-MM-DD separated by commas for \(name)."
            }
        }
        if !["stack", "replace_lower_in_group"].contains(rule.stacking) {
            return "Choose a valid stacking mode for \(name)."
        }
        if (rule.exclusionGroup?.utf16.count ?? 0) > 60 {
            return "Keep exclusion group names to 60 characters or fewer."
        }
        if let effective = rule.effectiveDate, !PayCalendar.isPayrollDate(effective) {
            return "Choose a valid effective date for \(name)."
        }
        if (rule.sourceNote?.utf16.count ?? 0) > 200 {
            return "Keep employer policy notes to 200 characters or fewer."
        }
        return nil
    }
}
