import Foundation

struct Policy {
    let kind: String
    let week: Int
    let anchor: Int

    func period(_ day: Int) -> Int {
        if kind == "none" { return day }
        if kind == "healthcare_8_80" { return day - positiveMod(day - anchor, 14) }
        return day - positiveMod(day + 4 - week, 7)
    }
}

struct Line {
    var kind: String
    var rule: String?
    var label: String
    var minutes: Int
    var rate: Int64?
    var cents: Decimal
}

struct DayPay {
    var day: Int
    var start: Int
    var job: String
    var shift: String
    var minutes: Int
    var hourlyUnits: Decimal = 0
    var flatUnits: Decimal = 0
    var lines: [Line] = []
}

struct ShiftChoices {
    var alternatives: [[DayPay]]
    var issues: [String]
    var timingReason: String?
    var exhausted: Bool
    var invariantBase: Bool
    var dates: [Int]
}

struct RuleValue {
    var rule: PayRule
    var rate: Int64?
    var multiplier: Int64?
    var flat: Int64?
    var effective: Int?
    var holidays: Set<Int>
    var isWindow: Bool { rule.kind == "time_window" || rule.kind == "holiday_date" }

    init(_ r: PayRule) throws {
        rule = r
        rate = r.ratePerHour.flatMap { PayMoney.cents($0) }
        multiplier = r.multiplier.flatMap(PayMoney.multiplierBps)
        flat = r.flatAmount.flatMap { PayMoney.cents($0) }
        effective = r.effectiveDate.flatMap(PayCalendar.dayNumber)
        holidays = Set((r.holidayDates ?? []).compactMap(PayCalendar.dayNumber))
        guard r.ratePerHour == nil || rate != nil, r.multiplier == nil || multiplier != nil,
              r.flatAmount == nil || flat != nil, r.effectiveDate == nil || effective != nil,
              (r.holidayDates ?? []).allSatisfy(PayCalendar.isPayrollDate),
              ["stack", "replace_lower_in_group"].contains(r.stacking),
              ["time_window", "holiday_date", "tag_hourly", "tag_multiplier", "flat_shift"].contains(r.kind),
              (r.spanStartDay == nil) == (r.spanEndDay == nil),
              (r.windowStartMin == nil) == (r.windowEndMin == nil) || r.spanStartDay != nil,
              (0...1439).contains(r.windowStartMin ?? 0), (0...1440).contains(r.windowEndMin ?? 1440),
              (0...6).contains(r.spanStartDay ?? 0), (0...6).contains(r.spanEndDay ?? 0),
              (r.daysOfWeek ?? []).allSatisfy({ (0...6).contains($0) }),
              ["exact_overlap", "majority_shift"].contains(r.windowMode ?? "exact_overlap") else {
            throw PayInputError("Invalid settings for rule \(r.name).")
        }
    }

    func active(_ day: Int) -> Bool { effective.map { day >= $0 } ?? true }

    func matches(_ minute: CivilMinute, effectiveDay: Int) -> Bool {
        guard active(effectiveDay) else { return false }
        let r = rule
        if r.kind == "holiday_date" {
            guard holidays.contains(minute.day) else { return false }
        } else if let start = r.spanStartDay, let end = r.spanEndDay {
            return Self.inWindow(minute.weekday * 1440 + minute.clock,
                (start * 1440 + (r.windowStartMin ?? 0)) % 10_080, (end * 1440 + (r.windowEndMin ?? 1440)) % 10_080)
        } else if let weekdays = r.daysOfWeek, !weekdays.contains(minute.weekday) { return false }
        guard let start = r.windowStartMin, let end = r.windowEndMin else { return true }
        return Self.inWindow(minute.clock, start, end)
    }

    private static func inWindow(_ value: Int, _ start: Int, _ end: Int) -> Bool {
        start == end || (start < end ? (start..<end).contains(value) : value >= start || value < end)
    }

    // Each unit is one 600,000th of a cent. All products here fit in the v1 rate bounds.
    func unitRate(_ base: Int64) -> Int64? {
        if rule.kind == "tag_multiplier" || (isWindow && (multiplier ?? 0) > 10_000) {
            return multiplier.map { base * ($0 - 10_000) }
        }
        return rate.map { $0 * 10_000 }
    }
}

private struct Cohort {
    var mask: UInt64
    var raw: [Int]
    var paid: Int
    var first: Int
    var range: ClosedRange<Int> { max(0, paid - raw[1])...min(raw[0], paid) }
}

struct PaySetup {
    let rules: [RuleValue]
    let rates: [(day: Int, cents: Int64)]

    init(_ job: PayJob) throws {
        guard (1...50).contains(job.rateHistory.count), job.payRules.count <= 60,
              Set(job.payRules.map(\.id)).count == job.payRules.count,
              Set(job.rateHistory.map(\.effectiveDate)).count == job.rateHistory.count,
              ["non_window_first","midpoint","proportional"].contains(job.breakWindowPolicy) else {
            throw PayInputError("Invalid rate history, premium rules, or break policy.")
        }
        rates = try job.rateHistory.map {
            guard let day = PayCalendar.dayNumber($0.effectiveDate), let rate = PayMoney.cents($0.baseRate) else {
                throw PayInputError("Invalid hourly rate or effective date.")
            }
            return (day, rate)
        }.sorted { $0.0 < $1.0 }
        rules = try job.payRules.map(RuleValue.init)
    }
}

extension PayEngine {
    public static func validateBreaks(_ shift: PayShift, allowLegacyClamping: Bool = false) throws {
        let elapsed = try PayCalendar.elapsedMinutes(shift)
        if !allowLegacyClamping && shift.unpaidBreakMinutes > elapsed { throw PayInputError("Unpaid break exceeds the shift duration.") }
        _ = try breakMask(shift, elapsed: elapsed)
    }

    static func breakMask(_ shift: PayShift, elapsed: Int) throws -> [Bool]? {
        guard (0...480).contains(shift.unpaidBreakMinutes) else { throw PayInputError("Invalid unpaid break duration.") }
        guard let breaks = shift.timedBreaks else { return nil }
        var mask = Array(repeating: false, count: elapsed)
        var total = 0
        for item in breaks {
            guard item.offsetMinutes >= 0, item.offsetMinutes < elapsed, item.minutes > 0,
                  item.minutes <= elapsed - item.offsetMinutes else { throw PayInputError("Timed break is outside the shift.") }
            for i in item.offsetMinutes..<(item.offsetMinutes + item.minutes) {
                guard !mask[i] else { throw PayInputError("Timed breaks overlap.") }
                mask[i] = true
            }
            total += item.minutes
        }
        guard total == shift.unpaidBreakMinutes else { throw PayInputError("Timed breaks must total the recorded unpaid minutes.") }
        return mask
    }
}

struct ShiftBuilder {
    let shift: PayShift
    let job: PayJob
    let setup: PaySetup
    let timeline: [CivilMinute]
    let original: Int
    let legacy: Bool
    let view: ClosedRange<Int>
    let overtimeCanChange: Bool
    let tagPeriodCanChange: Bool
    var choiceLimit = 512

    func build() throws -> ShiftChoices {
        let id = shift.id
        guard shift.tags.count <= 20, shift.tags.allSatisfy({ (0...1440).contains($0.minutes ?? 0) }) else {
            throw PayInputError("Invalid shift tags.")
        }
        let rules = setup.rules
        let days = legacy ? [original] : Set(timeline.map(\.day)).sorted()
        guard days.count <= 2 else { throw PayInputError("This shift spans more than two civil dates.") }
        let dates = days.isEmpty ? [original] : days
        let second = dates.count == 2
        let side = timeline.map { second && $0.day == dates[1] ? 1 : 0 }
        let baseRates = dates.map { day in
            setup.rates.last { $0.day <= day }?.cents ?? (legacy ? setup.rates.first?.cents : nil)
        }
        var issues: [String] = []
        if baseRates.contains(nil) { issues.append("\(id): Base rate needed for the shift date.") }
        let amounts = baseRates.map { $0 ?? 0 }
        let masks = timeline.map { minute in
            var mask: UInt64 = 0
            for (i, rule) in rules.enumerated() where rule.isWindow && rule.matches(minute, effectiveDay: legacy ? original : minute.day) {
                mask |= UInt64(1) << i
            }
            return mask
        }
        var exactBits: UInt64 = 0
        for (i, rule) in rules.enumerated() where rule.isWindow && rule.rule.windowMode != "majority_shift" {
            exactBits |= UInt64(1) << i
        }
        if !legacy && shift.unpaidBreakMinutes > timeline.count {
            throw PayInputError("Unpaid break exceeds the shift duration.")
        }
        let explicit = try PayEngine.breakMask(shift, elapsed: timeline.count)
        let unpaid = min(shift.unpaidBreakMinutes, timeline.count)
        let total = timeline.count - unpaid
        let fixedMask = explicit ?? policyBreak(masks: masks, exactBits: exactBits, unpaid: unpaid)
        var cohorts: [Cohort] = []
        var indexByMask: [UInt64: Int] = [:]
        for i in masks.indices {
            let mask = masks[i] & exactBits
            let k = indexByMask[mask] ?? cohorts.count
            if k == cohorts.count {
                indexByMask[mask] = k
                cohorts.append(Cohort(mask: mask, raw: [0, 0], paid: 0, first: 0))
            }
            cohorts[k].raw[side[i]] += 1
            if !fixedMask[i] {
                cohorts[k].paid += 1
                if side[i] == 0 { cohorts[k].first += 1 }
            }
        }
        if explicit == nil && job.breakWindowPolicy == "proportional" && unpaid > 0 && !cohorts.isEmpty {
            let targets = Self.apportion(cohorts.map { $0.raw.reduce(0,+) }, target: total, denominator: timeline.count)
            for k in cohorts.indices {
                cohorts[k].paid = targets[k]
                cohorts[k].first = min(cohorts[k].range.upperBound, max(cohorts[k].range.lowerBound, cohorts[k].first))
            }
        }
        // Non-window-first identifies a priority tier, not a time within a
        // tied tier. Moving a break between different marginal premiums can change pay.
        var tied: [Int] = []
        if !legacy && explicit == nil && unpaid > 0 && job.breakWindowPolicy == "non_window_first" {
            let levels = Dictionary(grouping: cohorts.indices) { cohorts[$0].mask.nonzeroBitCount }
            for indices in levels.values where indices.count > 1 {
                let raw = indices.reduce(0) { $0 + cohorts[$1].raw.reduce(0,+) }
                let paid = indices.reduce(0) { $0 + cohorts[$1].paid }
                guard paid > 0, paid < raw else { continue }
                func marginal(_ index: Int) -> [Decimal] {
                    var gross = Decimal(0), eligible = Decimal(0)
                    for k in rules.indices where cohorts[index].mask & (UInt64(1) << k) != 0 {
                        if rules[k].rule.stacking == "replace_lower_in_group" { return [Decimal(index), -1] }
                        let rate = Decimal(rules[k].unitRate(amounts[0]) ?? 0)
                        gross += rate
                        if rules[k].rule.includeInRegularRate { eligible += rate }
                    }
                    return [gross, eligible]
                }
                let first = marginal(indices[0])
                if amounts.first != amounts.last || indices.dropFirst().contains(where: { marginal($0) != first }) {
                    tied = indices.sorted()
                }
            }
        }
        let flexBreak = !tied.isEmpty || (second && explicit == nil && unpaid > 0 && job.breakWindowPolicy != "midpoint" && cohorts.contains { $0.range.count > 1 })
        let splitNeeded = second && (view.contains(dates[0]) != view.contains(dates[1]) ||
            amounts[0] != amounts[1] || baseRates[0] != baseRates[1] || overtimeCanChange ||
            rules.contains { $0.active(dates[0]) != $0.active(dates[1]) })
        var tags: [PayTag] = []
        for tag in shift.tags {
            let key = Self.tagKey(tag.tagKey)
            guard !key.isEmpty else { continue }
            if let k = tags.firstIndex(where: { $0.tagKey == key }) {
                tags[k].minutes = tags[k].minutes.flatMap { a in tag.minutes.map { max(a, $0) } }
            } else { tags.append(PayTag(tagKey: key, label: tag.label, minutes: tag.minutes)) }
        }
        let tagRules = tags.map { tag in
            rules.indices.filter { !rules[$0].isWindow && Self.tagKey(rules[$0].rule.tagKey ?? "") == tag.tagKey &&
                dates.contains(where: rules[$0].active) }
        }
        for k in tags.indices where tagRules[k].isEmpty {
            issues.append("\(id): \(tags[k].label) rule not set.")
        }
        let flexTag = second && tags.indices.contains { t in tagRules[t].contains { rules[$0].rule.kind != "flat_shift" } &&
            (0..<total).contains(tags[t].minutes ?? total) && tags[t].minutes != 0 }
        let tagAllowance = tags.map { min(total, $0.minutes ?? total) }
        let majority = rules.indices.map { k in
            rules[k].rule.windowMode == "majority_shift" && !timeline.isEmpty &&
                masks.reduce(0) { $0 + (($1 & (UInt64(1) << k)) != 0 ? 1 : 0) } * 2 >= timeline.count
        }
        let proportionalTargets = explicit == nil && job.breakWindowPolicy == "proportional" ?
            proportionalRuleMinutes(masks: masks, exactBits: exactBits, paid: total) : [:]
        let rawRuleMinutes = rules.indices.map { k in
            var counts = [0,0]
            if !proportionalTargets.isEmpty {
                for i in masks.indices where masks[i] & (UInt64(1) << k) != 0 { counts[side[i]] += 1 }
            }
            return counts
        }
        var actualStart: Int?
        let zone = shift.timeZoneID.flatMap(TimeZone.init(identifier:))
        if let zone, let start = PayCalendar.clockMinutes(shift.startTime), let end = PayCalendar.clockMinutes(shift.endTime, allow2400:true) {
            actualStart = try PayCalendar.zonedRange(shift, day:original,start:start,end:end,zone:zone).lowerBound
        }
        let firstClocks = dates.map { day in
            guard let index = timeline.firstIndex(where: { legacy || $0.day == day }) else { return 0 }
            if let actualStart, let zone {
                // Keep both occurrences of a repeated hour in absolute chronological order.
                let noon = Date(timeIntervalSince1970:Double(day*86_400 + 43_200))
                return actualStart + index*60 - day*86_400 + zone.secondsFromGMT(for:noon)
            }
            return timeline[index].clock * 60
        }
        var alternatives: [[DayPay]] = []
        var exhausted = false
        func record(_ firstPaid: [Int], _ tagFirst: [Int], _ dayPaid: [Int]) {
            if alternatives.count == choiceLimit { exhausted = true; return }
            var rows = dates.indices.map { k in DayPay(day: dates[k], start: firstClocks[k], job: job.id, shift: id, minutes: dayPaid[k]) }
            var candidates: [(rule: Int, total: Decimal, slices: [(Int, Int64?, Decimal)])] = []
            for (k, rule) in rules.enumerated() {
                var quantities = [0, 0]
                let matchingTag = tagRules.firstIndex { $0.contains(k) }
                if rule.isWindow {
                    if rule.rule.windowMode == "majority_shift" {
                        if majority[k] { quantities = dayPaid }
                    } else {
                        for (c, cohort) in cohorts.enumerated() where cohort.mask & (UInt64(1) << k) != 0 {
                            quantities[0] += firstPaid[c]
                            quantities[1] += cohort.paid - firstPaid[c]
                        }
                        if let target = proportionalTargets[k], target != quantities[0] + quantities[1] {
                            // Preserve the policy's independently rounded window minutes. Allocate
                            // any residual to the earliest eligible date, within its actual paid capacity.
                            let firstLimit = min(rawRuleMinutes[k][0], dayPaid[0])
                            let secondLimit = min(rawRuleMinutes[k][1], dayPaid[1])
                            let low = max(0, target - secondLimit), high = min(target, firstLimit)
                            if low <= high {
                                quantities[0] = min(high, max(low, target - quantities[1]))
                                quantities[1] = target - quantities[0]
                            } else {
                                issues.append("\(id): Proportional window allocation needs timed breaks for \(rule.rule.name).")
                                continue
                            }
                        }
                    }
                } else if let t = matchingTag { quantities = [tagFirst[t], tagAllowance[t] - tagFirst[t]] }
                else { continue }
                for d in dates.indices where !rule.active(dates[d]) { quantities[d] = 0 }
                var calculated: [(Int, Int64?, Decimal)] = []
                if rule.rule.kind == "flat_shift" {
                    guard matchingTag != nil else { continue }
                    guard let flat = rule.flat else {
                        issues.append("\(id): Amount needed for \(rule.rule.name).")
                        continue
                    }
                    // A fixed award pays once. Allocate it to eligible worked dates before calculating each period's overtime.
                    let eligible = dates.indices.map { rule.active(dates[$0]) ? dayPaid[$0] : 0 }
                    let paid = eligible.reduce(0,+)
                    if paid == 0 && !rule.active(dates[0]) { continue }
                    var prior = Decimal(0)
                    var cumulative = 0
                    for d in dates.indices {
                        cumulative += eligible[d]
                        let next = paid == 0 ? Decimal(flat) : Exact.rounded(Decimal(flat) * Decimal(cumulative), Decimal(paid))
                        calculated.append((0, nil, (next - prior) * Exact.scale))
                        prior = next
                    }
                } else {
                    for d in dates.indices {
                        guard let unitRate = rule.unitRate(amounts[d]) else {
                            if quantities[d] > 0 { issues.append("\(id): Rate needed for \(rule.rule.name).") }
                            calculated.append((0, nil, 0))
                            continue
                        }
                        calculated.append((quantities[d], unitRate % 10_000 == 0 ? unitRate / 10_000 : nil, Decimal(unitRate) * Decimal(quantities[d])))
                    }
                }
                let gross = calculated.reduce(Decimal(0)) { $0 + $1.2 }
                if gross > 0 { candidates.append((k, Exact.rounded(gross, Exact.scale), calculated)) }
            }
            var winners: [String:Int] = [:]
            for (i,candidate) in candidates.enumerated() {
                let r = rules[candidate.rule].rule
                guard r.stacking == "replace_lower_in_group", let group = r.exclusionGroup?.lowercased().trimmingCharacters(in: .whitespacesAndNewlines), !group.isEmpty else { continue }
                if let old = winners[group], candidates[old].total >= candidate.total { continue }
                winners[group] = i
            }
            func append(_ values: [(Int, Int64?, Decimal)], rule: RuleValue?) {
                var prior = Decimal(0)
                var cumulative = Decimal(0)
                for d in rows.indices {
                    let (minutes, rate, units) = values[d]
                    cumulative += units
                    let next = Exact.rounded(cumulative, Exact.scale)
                    let cents = next - prior
                    prior = next
                    guard minutes > 0 || units > 0 else { continue }
                    rows[d].lines.append(Line(kind: rule == nil ? "base" : "premium", rule: rule?.rule.id,
                        label: rule?.rule.name ?? "Base pay", minutes: minutes, rate: rate, cents: cents))
                    if rule?.rule.includeInRegularRate ?? true {
                        let basis = legacy ? cents * Exact.scale : units
                        if rule?.rule.kind == "flat_shift" { rows[d].flatUnits += basis }
                        else { rows[d].hourlyUnits += basis }
                    }
                }
            }
            append(dates.indices.map { d in
                (baseRates[d] == nil ? 0 : dayPaid[d], baseRates[d], Decimal(amounts[d]) * Decimal(dayPaid[d]) * 10_000)
            }, rule: nil)
            for (i,candidate) in candidates.enumerated() {
                let r = rules[candidate.rule]
                if r.rule.stacking == "replace_lower_in_group", let g = r.rule.exclusionGroup?.lowercased().trimmingCharacters(in: .whitespacesAndNewlines),
                   let winner = winners[g], winner != i { continue }
                append(candidate.slices, rule: r)
            }
            alternatives.append(rows)
        }
        func varyTags(_ k: Int, _ paid: [Int], _ byTag: [Int], _ portions: [Int]) {
            if exhausted { return }
            guard k < tags.count else { record(portions, byTag, paid); return }
            let low = max(0, tagAllowance[k] - paid[1]), high = min(tagAllowance[k], paid[0])
            let relevant = second && (view.contains(dates[0]) != view.contains(dates[1]) || tagPeriodCanChange ||
                tagRules[k].contains { i in
                    let rule = rules[i]
                    return rule.active(dates[0]) != rule.active(dates[1]) ||
                        (rule.rule.kind == "tag_multiplier" && amounts[0] != amounts[1])
                })
            let choices = relevant && flexTag && tagRules[k].contains(where: { rules[$0].rule.kind != "flat_shift" }) ? low...high : high...high
            for n in choices { varyTags(k + 1, paid, byTag + [n], portions); if exhausted { break } }
        }
        func varyBreak(_ k: Int, _ first: [Int]) {
            if exhausted { return }
            guard k < cohorts.count else {
                let n = first.reduce(0,+)
                varyTags(0, [n, total-n], [], first)
                return
            }
            let c = cohorts[k]
            let preferred = min(c.range.upperBound, max(c.range.lowerBound, c.first))
            let choices = splitNeeded && flexBreak ? c.range : preferred...preferred
            for n in choices { varyBreak(k+1, first+[n]); if exhausted { break } }
        }
        func varyTied(_ position: Int, _ remaining: Int) {
            if exhausted { return }
            guard position < tied.count else { varyBreak(0, []); return }
            let k = tied[position], raw = cohorts[k].raw.reduce(0,+)
            let laterCapacity = tied.dropFirst(position + 1).reduce(0) { $0 + cohorts[$1].raw.reduce(0,+) }
            for paid in max(0,remaining - laterCapacity)...min(remaining,raw) {
                cohorts[k].paid = paid
                varyTied(position+1, remaining-paid)
                if exhausted { break }
            }
        }
        varyTied(0, tied.reduce(0) { $0 + cohorts[$1].paid })
        var reasons: [String] = []
        if flexBreak { reasons.append("Break time needed") }
        if flexTag { reasons.append("Tag time needed") }
        return ShiftChoices(alternatives: alternatives, issues: Array(Set(issues)), timingReason: reasons.isEmpty ? nil : "\(id): " + reasons.joined(separator: ". "),
            exhausted: exhausted, invariantBase: dates.allSatisfy(view.contains) && Set(baseRates).count == 1, dates: dates)
    }

    private func policyBreak(masks: [UInt64], exactBits: UInt64, unpaid: Int) -> [Bool] {
        var mask = Array(repeating: false, count: masks.count)
        guard unpaid > 0 else { return mask }
        if job.breakWindowPolicy == "midpoint" {
            let first = (masks.count - unpaid) / 2
            for i in first..<(first + unpaid) { mask[i] = true }
            return mask
        }
        let levels = Dictionary(grouping: masks.indices) { (masks[$0] & exactBits).nonzeroBitCount }
        var remaining = unpaid
        for k in levels.keys.sorted() {
            let indices = levels[k]!
            let count = min(remaining, indices.count)
            let start = (indices.count - count) / 2
            for i in indices[start..<(start + count)] { mask[i] = true }
            remaining -= count
            if remaining == 0 { break }
        }
        return mask
    }

    private static func apportion(_ counts: [Int], target: Int, denominator: Int) -> [Int] {
        guard denominator > 0 else { return Array(repeating: 0, count: counts.count) }
        let products = counts.map { $0 * target }
        var allocated = products.map { $0 / denominator }
        let targetTotal = (products.reduce(0,+) + denominator / 2) / denominator
        let order = counts.indices.sorted {
            let a = products[$0] % denominator, b = products[$1] % denominator
            return a == b ? $0 < $1 : a > b
        }
        for i in order.prefix(targetTotal - allocated.reduce(0,+)) { allocated[i] += 1 }
        return allocated
    }

    private func proportionalRuleMinutes(masks: [UInt64], exactBits: UInt64, paid: Int) -> [Int:Int] {
        guard !masks.isEmpty else { return [:] }
        let indices = setup.rules.indices.filter { exactBits & (UInt64(1) << $0) != 0 }
        let counts = indices.map { k in masks.filter { $0 & (UInt64(1) << k) != 0 }.count }
        let values = masks.allSatisfy { ($0 & exactBits).nonzeroBitCount <= 1 } && indices.count > 1 ?
            Self.apportion(counts, target: paid, denominator: masks.count) :
            counts.map { ($0 * paid + masks.count / 2) / masks.count }
        return Dictionary(uniqueKeysWithValues: zip(indices, values))
    }

    private static func tagKey(_ text: String) -> String {
        text.lowercased().split(whereSeparator: { $0.isWhitespace }).joined(separator: "_")
    }
}
