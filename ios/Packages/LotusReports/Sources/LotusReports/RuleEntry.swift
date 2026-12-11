import Foundation
import PayCore

public enum RuleEntry {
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

    public static func problem(_ rule: PayRule) -> String? {
        let name = rule.name.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty { return "Name each pay rule." }
        if requiresTag(rule.kind) && (rule.tagKey ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return "Enter the shift tag that triggers \(name)."
        }
        switch rule.kind {
        case "flat_shift":
            if rule.flatAmount.flatMap({ PayMoney.cents($0) }) == nil { return "Enter the flat dollar amount for \(name)." }
        case "tag_multiplier":
            if rule.multiplier.flatMap(PayMoney.multiplierBps) == nil { return "Enter the total multiplier for \(name)." }
        case "time_window", "holiday_date":
            if let multiplier = rule.multiplier {
                if PayMoney.multiplierBps(multiplier) == nil { return "Enter the total multiplier for \(name)." }
            } else if rule.ratePerHour.flatMap({ PayMoney.cents($0) }) == nil { return "Enter the hourly premium for \(name)." }
            if rule.kind == "holiday_date", (rule.holidayDates ?? []).isEmpty { return "Enter a date for \(name)." }
            if rule.kind == "time_window", rule.windowStartMin == nil || rule.windowEndMin == nil { return "Set both times for \(name)." }
        case "tag_hourly":
            if rule.ratePerHour.flatMap({ PayMoney.cents($0) }) == nil { return "Enter the hourly premium for \(name)." }
        default: return "Select a supported rule for \(name)."
        }
        return nil
    }
}
