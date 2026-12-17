import Foundation

private struct SourceShift {
    let shift: PayShift
    let job: PayJob
    let setup: PaySetup
    let date: Int
    let timeline: [CivilMinute]
    let dates: [Int]
}

private struct LineKey: Hashable {
    var shift: String
    var kind: String
    var rule: String?
}

private struct JobKind: Hashable, Comparable {
    var job: String
    var kind: String
    static func < (lhs: JobKind, rhs: JobKind) -> Bool {
        (lhs.job, lhs.kind) < (rhs.job, rhs.kind)
    }
}

private struct Observed {
    var total: Decimal = 0
    var minutes = 0
    var slices: [PayComponent] = []
}

public enum PayEngine {
    public static let ruleVersion = "native-2.0"
    public static let legacySource = "19df709ff8ff97b16f651c4de55062c0f125799b"

    public static func estimate(jobs: [PayJob], shifts: [PayShift], from: String, through: String) -> PayEstimate {
        calculate(jobs: jobs, shifts: shifts, from: from, through: through, forecast: false, legacy: false)
    }

    public static func forecast(jobs: [PayJob], shifts: [PayShift], from: String, through: String) -> PayEstimate {
        calculate(jobs: jobs, shifts: shifts, from: from, through: through, forecast: true, legacy: false)
    }

    public static func legacyEstimate(jobs: [PayJob], shifts: [PayShift], from: String, through: String) -> PayEstimate {
        calculate(jobs: jobs, shifts: shifts, from: from, through: through, forecast: false, legacy: true)
    }

    private static func calculate(jobs: [PayJob], shifts: [PayShift], from: String, through: String, forecast: Bool, legacy: Bool) -> PayEstimate {
        func empty(_ reason: String) -> PayEstimate { PayEstimate(grossCents: 0, issues: [reason], components: [], perJobCents: [:]) }
        guard let start = PayCalendar.marginDayNumber(from), let end = PayCalendar.marginDayNumber(through), start <= end else {
            return empty("Choose a valid inclusive pay date range.")
        }
        guard jobs.count <= 50, shifts.count <= 5000, Set(jobs.map(\.id)).count == jobs.count,
              Set(shifts.map(\.id)).count == shifts.count else { return empty("The dataset exceeds the supported limits or contains duplicate IDs.") }
        let view = start...end
        let byID = Dictionary(uniqueKeysWithValues: jobs.map { ($0.id,$0) })
        var policies: [String: Policy] = [:]
        var conflicts: [String:String] = [:]
        var setups: [String: PaySetup] = [:]
        var setupProblems: [String: String] = [:]
        // Reconstruct v1 using its first-active precedence. Native pools require all roles to agree.
        for job in jobs.filter({ $0.archived != true }) + jobs.filter({ $0.archived == true }) {
            if policies[job.employerGroupId] == nil {
                let supported = ["none","flsa_40","california_daily","healthcare_8_80"].contains(job.overtimePolicy)
                    && (0...6).contains(job.workweekStartDay) && PayCalendar.isPayrollDate(job.payPeriodAnchorDate)
                policies[job.employerGroupId] = Policy(kind: supported ? job.overtimePolicy : "unknown", week: job.workweekStartDay,
                    anchor: PayCalendar.dayNumber(job.payPeriodAnchorDate) ?? 0)
                if !legacy {
                    if let issue = poolConflict(jobs: jobs, for: job) {
                        conflicts[job.employerGroupId] = issue
                        policies[job.employerGroupId] = Policy(kind:"none",week:0,anchor:0)
                    } else {
                        policies[job.employerGroupId] = Policy(kind:job.overtimePolicy,week:job.workweekStartDay,
                            anchor:PayCalendar.dayNumber(job.payPeriodAnchorDate) ?? 0)
                    }
                }
            }
            do { setups[job.id] = try PaySetup(job) }
            catch { setupProblems[job.id] = error.localizedDescription }
        }
        var issues = Set<String>()
        var unresolvedPeriods: [String:Set<Int>] = [:]
        var groups: [String: [SourceShift]] = [:]
        for shift in shifts {
            if shift.status == "cancelled" || (!forecast && shift.status == "scheduled") { continue }
            guard let day = PayCalendar.dayNumber(shift.date) else { issues.insert("\(shift.id): Invalid shift date."); continue }
            // Context contains the full 14-day FLSA 8/80 period on either side, plus an incoming overnight.
            guard (start-15...end+14).contains(day) else { continue }
            guard let job = byID[shift.jobId] else {
                if view.overlaps(day...day+1) { issues.insert("\(shift.id): Unknown job \(shift.jobId).") }
                continue
            }
            do {
                guard ["worked","scheduled"].contains(shift.status) else { throw PayInputError("Invalid shift status.") }
                guard let setup = setups[job.id] else { throw PayInputError(setupProblems[job.id] ?? "Job settings needed.") }
                guard policies[job.employerGroupId]?.kind != "unknown" else { throw PayInputError("Employer overtime settings needed.") }
                if legacy && (shift.timeZoneID != nil || shift.timedBreaks != nil || shift.startFold != nil || shift.endFold != nil) {
                    throw PayInputError("The v1 engine cannot reconstruct a shift with native time or break fields.")
                }
                let timeline = try PayCalendar.timeline(shift)
                let workedDays = legacy ? [day] : Set(timeline.map(\.day)).sorted()
                groups[job.employerGroupId, default: []].append(SourceShift(shift: shift, job: job, setup: setup,
                    date: day, timeline: timeline, dates: workedDays.isEmpty ? [day] : workedDays))
            } catch {
                if let policy = policies[job.employerGroupId], policy.kind != "unknown" {
                    let length = policy.kind == "none" ? 1 : (policy.kind == "healthcare_8_80" ? 14 : 7)
                    for date in [day, day+1] {
                        let period = policy.period(date)
                        if view.overlaps(period...(period+length-1)) {
                            unresolvedPeriods[job.employerGroupId, default: []].insert(period)
                            issues.insert("\(shift.id): \(error.localizedDescription)")
                        }
                    }
                } else { issues.insert("\(shift.id): \(error.localizedDescription)") }
            }
        }
        var output: [PayComponent] = []
        for (group, items) in groups {
            guard let policy = policies[group] else { continue }
            let sorted = items.sorted {
                let a = policy.period($0.dates[0]), b = policy.period($1.dates[0])
                return a == b ? ($0.date, $0.shift.id) < ($1.date, $1.shift.id) : a < b
            }
            var clusters: [[SourceShift]] = []
            var last = Int.min
            for item in sorted {
                let lower = policy.period(item.dates[0]), upper = policy.period(item.dates.last!)
                if lower > last { clusters.append([]) }
                clusters[clusters.count-1].append(item)
                last = max(last, upper)
            }
            for cluster in clusters where cluster.contains(where: { $0.dates.contains(where: view.contains) }) {
                if let issue = conflicts[group] { issues.insert(issue) }
                do {
                    let bad = cluster.contains { $0.dates.contains { unresolvedPeriods[group]?.contains(policy.period($0)) == true } }
                    output += try evaluate(cluster, policy: policy, view: view, legacy: legacy, unresolvedGroup: bad, issues: &issues)
                } catch { issues.insert(error.localizedDescription) }
            }
        }
        output.sort { ($0.date, $0.shiftId, $0.kind, $0.ruleId ?? "") < ($1.date, $1.shiftId, $1.kind, $1.ruleId ?? "") }
        var total: Int64 = 0
        var perJob: [String:Int64] = [:]
        for line in output {
            let addition = total.addingReportingOverflow(line.cents)
            guard !addition.overflow else { return empty("Gross exceeds the supported cent total.") }
            total = addition.partialValue
            perJob[line.jobId, default: 0] += line.cents
        }
        return PayEstimate(grossCents: total, issues: issues.sorted(), components: output, perJobCents: perJob,
            overlapWarnings: overlapWarnings(shifts: shifts, from: from, through: through))
    }

    private static func evaluate(_ items: [SourceShift], policy: Policy, view: ClosedRange<Int>, legacy: Bool,
                                 unresolvedGroup: Bool, issues: inout Set<String>) throws -> [PayComponent] {
        var dayMaximum: [Int:Int] = [:]
        var periodMaximum: [Int:Int] = [:]
        for item in items {
            if legacy { dayMaximum[item.date, default: 0] += item.timeline.count }
            else { for m in item.timeline { dayMaximum[m.day, default: 0] += 1 } }
        }
        for (day, count) in dayMaximum { periodMaximum[policy.period(day), default: 0] += count }
        var choices: [ShiftChoices] = []
        var bad = unresolvedGroup
        let zones = Set(items.compactMap(\.shift.timeZoneID))
        if zones.count > 1 && policy.kind != "none" {
            issues.insert("Employer group \(items[0].job.employerGroupId): Confirm the common workweek time zone for these workplaces.")
            bad = true
        }
        var alternativeBudget = 2048
        for item in items {
            let days = item.dates
            let periods = days.map(policy.period)
            let threshold = policy.kind == "healthcare_8_80" ? 4800 : 2400
            let crossing = Set(periods).count > 1
            let weekly = periods.contains { (periodMaximum[$0] ?? 0) > threshold }
            let daily = days.contains { (dayMaximum[$0] ?? 0) > 480 }
            let seventh = policy.kind == "california_daily" && Set(periods).contains { period in
                (0..<7).allSatisfy { (dayMaximum[period + $0] ?? 0) > 0 } &&
                    ((periodMaximum[period] ?? 0) > 1800 || (0..<7).contains { (dayMaximum[period + $0] ?? 0) > 360 })
            }
            let overlapping = weekly && days.count > 1 && items.contains { other in
                guard other.shift.id != item.shift.id, let a = item.timeline.first, let b = item.timeline.last,
                      let c = other.timeline.first, let d = other.timeline.last else { return false }
                return (a.day,a.clock) <= (d.day,d.clock) && (c.day,c.clock) <= (b.day,b.clock)
            }
            let canChange = policy.kind != "none" && ((weekly && crossing) || overlapping ||
                ((policy.kind == "healthcare_8_80" || policy.kind == "california_daily") && daily) || (policy.kind == "california_daily" && seventh))
            do {
                let choice = try ShiftBuilder(shift: item.shift, job: item.job, setup: item.setup, timeline: item.timeline, original: item.date,
                    legacy: legacy, view: view, overtimeCanChange: canChange, tagPeriodCanChange: crossing && canChange,
                    choiceLimit: max(1,min(512,alternativeBudget))).build()
                choices.append(choice)
                alternativeBudget -= choice.alternatives.count - 1
            } catch {
                bad = true
                issues.insert("\(item.shift.id): \(error.localizedDescription)")
            }
        }
        guard !choices.isEmpty else { return [] }
        var choicesCount = 1
        for choice in choices {
            if choice.exhausted || choice.alternatives.count > 2048 / choicesCount { choicesCount = 2049; break }
            choicesCount *= choice.alternatives.count
        }
        let base = choices.flatMap { $0.alternatives[0] }
        let first = try observed(base, policy: policy, view: view, legacy: legacy)
        let hasOT = first.keys.contains { $0.kind == "overtime" || $0.kind == "doubletime" }
        let blockedOT = Set(first.keys.filter { bad && ($0.kind == "overtime" || $0.kind == "doubletime") })
        let shiftJob = Dictionary(uniqueKeysWithValues: items.map { ($0.shift.id, $0.job.id) })
        var varying = blockedOT
        var invariantCombined = Set<String>()
        var invariantNonOtOnly = Set<String>()
        var invariantJobOT = Set<JobKind>()
        var resolvedJobOTKeys = Set<LineKey>()
        var baseMinimum: [LineKey:[PayComponent]] = [:]
        for choice in choices where !choice.issues.isEmpty && (hasOT || choice.dates.contains(where: view.contains)) {
            issues.formUnion(choice.issues)
        }
        let movable = choices.indices.filter { choices[$0].alternatives.count > 1 || choices[$0].exhausted }
        if choicesCount > 2048 {
            // Bound the Cartesian product of unresolved times. Never publish a guessed premium.
            for i in movable {
                let c = choices[i], shift = c.alternatives[0][0].shift
                if let reason = c.timingReason { issues.insert(reason) }
                varying.formUnion(first.keys.filter { $0.shift == shift && !($0.kind == "base" && c.invariantBase) })
            }
            varying.formUnion(first.keys.filter { $0.kind == "overtime" || $0.kind == "doubletime" })
        } else if !movable.isEmpty {
            let fixed = choices.indices.filter { !movable.contains($0) }.flatMap { choices[$0].alternatives[0] }
            var selected: [[DayPay]] = []
            var changed = false
            func shiftSums(_ values: [LineKey:Observed]) -> [String:Decimal] {
                var sums: [String:Decimal] = [:]
                for (key,value) in values { sums[key.shift, default: 0] += value.total }
                return sums
            }
            func shiftNonOtSums(_ values: [LineKey:Observed]) -> [String:Decimal] {
                var sums: [String:Decimal] = [:]
                for (key,value) in values where key.kind != "overtime" && key.kind != "doubletime" {
                    sums[key.shift, default: 0] += value.total
                }
                return sums
            }
            func jobOtSums(_ values: [LineKey:Observed]) -> [JobKind:(Decimal, Int)] {
                var sums: [JobKind:(Decimal, Int)] = [:]
                for (key,value) in values where key.kind == "overtime" || key.kind == "doubletime" {
                    guard let job = shiftJob[key.shift] else { continue }
                    let jk = JobKind(job: job, kind: key.kind)
                    let prev = sums[jk] ?? (0, 0)
                    sums[jk] = (prev.0 + value.total, prev.1 + value.minutes)
                }
                return sums
            }
            let baseline = shiftSums(first)
            let baselineNonOt = shiftNonOtSums(first)
            let baselineJobOt = jobOtSums(first)
            baseMinimum = first.filter { $0.key.kind == "base" }.mapValues(\.slices)
            var uncertainShiftTotals = Set<String>()
            var uncertainShiftNonOt = Set<String>()
            var uncertainJobOt = Set<JobKind>()
            func compare(_ position: Int) throws {
                if position < movable.count {
                    for alternative in choices[movable[position]].alternatives {
                        selected.append(alternative)
                        try compare(position+1)
                        selected.removeLast()
                    }
                } else {
                    let observed = try Self.observed(fixed + selected.flatMap { $0 }, policy: policy, view: view, legacy: legacy)
                    for (key,previous) in baseMinimum {
                        let slices = observed[key]?.slices ?? []
                        baseMinimum[key] = previous.compactMap { old in
                            guard let current = slices.first(where: { $0.date == old.date }) else { return nil }
                            return (current.cents,current.minutes) < (old.cents,old.minutes) ? current : old
                        }
                    }
                    let sums = shiftSums(observed)
                    for id in Set(baseline.keys).union(sums.keys) where (baseline[id] ?? 0) != (sums[id] ?? 0) {
                        uncertainShiftTotals.insert(id)
                    }
                    let nonOt = shiftNonOtSums(observed)
                    for id in Set(baselineNonOt.keys).union(nonOt.keys) where (baselineNonOt[id] ?? 0) != (nonOt[id] ?? 0) {
                        uncertainShiftNonOt.insert(id)
                    }
                    let otSums = jobOtSums(observed)
                    for jk in Set(baselineJobOt.keys).union(otSums.keys) {
                        let a = baselineJobOt[jk] ?? (0, 0), b = otSums[jk] ?? (0, 0)
                        if a.0 != b.0 || a.1 != b.1 { uncertainJobOt.insert(jk) }
                    }
                    for key in Set(first.keys).union(observed.keys) {
                        if (observed[key]?.total ?? 0) != (first[key]?.total ?? 0) {
                            changed = true
                            varying.insert(key)
                        }
                    }
                }
            }
            try compare(0)
            if changed {
                var blockedJobKinds = Set<JobKind>()
                for key in blockedOT {
                    if let job = shiftJob[key.shift] { blockedJobKinds.insert(JobKind(job: job, kind: key.kind)) }
                }
                for key in varying where key.kind == "overtime" || key.kind == "doubletime" {
                    guard let job = shiftJob[key.shift] else { continue }
                    let jk = JobKind(job: job, kind: key.kind)
                    if !uncertainJobOt.contains(jk) && !blockedJobKinds.contains(jk) {
                        invariantJobOT.insert(jk)
                    }
                }
                let resolvedByJobOT = Set(varying.filter { key in
                    guard (key.kind == "overtime" || key.kind == "doubletime"),
                          let job = shiftJob[key.shift] else { return false }
                    return invariantJobOT.contains(JobKind(job: job, kind: key.kind))
                })
                resolvedJobOTKeys = resolvedByJobOT
                var unresolvedShifts = Set<String>()
                for id in Set(varying.map(\.shift)) {
                    let remaining = varying.filter { $0.shift == id && !resolvedByJobOT.contains($0) }
                    if remaining.isEmpty { continue }
                    let hasBlocked = blockedOT.contains { $0.shift == id }
                    let remainingNonOt = remaining.filter { $0.kind != "overtime" && $0.kind != "doubletime" }
                    let remainingOt = remaining.filter { $0.kind == "overtime" || $0.kind == "doubletime" }
                    if !remainingNonOt.isEmpty && !uncertainShiftNonOt.contains(id) {
                        invariantCombined.insert(id)
                        if !remainingOt.isEmpty || hasBlocked {
                            invariantNonOtOnly.insert(id)
                            unresolvedShifts.insert(id)
                        }
                    } else if !hasBlocked && !resolvedByJobOT.contains(where: { $0.shift == id }) && !uncertainShiftTotals.contains(id) {
                        invariantCombined.insert(id)
                    } else {
                        unresolvedShifts.insert(id)
                    }
                }
                if !unresolvedShifts.isEmpty {
                    for i in movable { if let reason = choices[i].timingReason { issues.insert(reason) } }
                }
            }
        }
        let flexible = Dictionary(uniqueKeysWithValues: choices.filter { $0.timingReason != nil && $0.dates.count > 1 }.map {
            ($0.alternatives[0][0].shift, $0.dates)
        })
        var components: [PayComponent] = []
        // On a clipped or mixed-rate shift, these civil-date base minutes are paid
        // under every feasible placement. Variable premiums remain excluded.
        for key in varying where key.kind == "base" && !invariantCombined.contains(key.shift) {
            for var line in baseMinimum[key] ?? [] where line.cents > 0 {
                line.label = "Guaranteed base pay"
                line.isGuaranteedMinimum = true
                components.append(line)
            }
        }
        for jk in invariantJobOT.sorted() {
            let entries = first.filter { resolvedJobOTKeys.contains($0.key) && shiftJob[$0.key.shift] == jk.job && $0.key.kind == jk.kind }
            let slices = entries.values.flatMap(\.slices).sorted { ($0.date, $0.shiftId) < ($1.date, $1.shiftId) }
            guard var combined = slices.first else { continue }
            combined.cents = try Exact.int64(entries.values.reduce(Decimal(0)) { $0 + $1.total })
            combined.minutes = entries.values.reduce(0) { $0 + $1.minutes }
            combined.throughDate = slices.last?.date == combined.date ? nil : slices.last?.date
            combined.ruleId = nil
            combined.rateCentsPerHour = nil
            combined.label = jk.kind == "doubletime" ? "Combined double-time premium" : "Combined overtime premium"
            components.append(combined)
        }
        for id in invariantCombined.sorted() {
            let nonOtOnly = invariantNonOtOnly.contains(id)
            let changed = first.filter {
                $0.key.shift == id && varying.contains($0.key) && !resolvedJobOTKeys.contains($0.key) &&
                    (!nonOtOnly || ($0.key.kind != "overtime" && $0.key.kind != "doubletime"))
            }
            let slices = changed.values.flatMap(\.slices).sorted { ($0.date,$0.kind) < ($1.date,$1.kind) }
            guard var combined = slices.first else { continue }
            combined.cents = try Exact.int64(changed.values.reduce(Decimal(0)) { $0 + $1.total })
            combined.throughDate = slices.last?.date == combined.date ? nil : slices.last?.date
            combined.kind = "combined"
            combined.ruleId = nil
            combined.rateCentsPerHour = nil
            combined.minutes = 0
            combined.minutesAreExact = false
            combined.label = "Combined pay for components with unresolved timing"
            components.append(combined)
        }
        for (key, value) in first where !varying.contains(key) {
            guard let dates = flexible[key.shift], dates.allSatisfy(view.contains), var line = value.slices.first else {
                components += value.slices
                continue
            }
            // Only the shift-wide amount is known when alternative placements cross dates.
            line.date = PayCalendar.ymd(dates[0])
            line.throughDate = PayCalendar.ymd(dates[1])
            line.minutes = value.minutes
            line.cents = try Exact.int64(value.total)
            if !value.slices.allSatisfy({ $0.rateCentsPerHour == line.rateCentsPerHour }) { line.rateCentsPerHour = nil }
            components.append(line)
        }
        return components
    }

    private static func observed(_ rows: [DayPay], policy: Policy, view: ClosedRange<Int>, legacy: Bool) throws -> [LineKey:Observed] {
        var result: [LineKey:Observed] = [:]
        for row in addOvertime(to: rows, policy: policy, legacy: legacy) where view.contains(row.day) {
            let date = PayCalendar.ymd(row.day)
            for line in row.lines {
                let key = LineKey(shift: row.shift, kind: line.kind, rule: line.rule)
                result[key, default: Observed()].total += line.cents
                result[key, default: Observed()].minutes += line.minutes
                result[key, default: Observed()].slices.append(PayComponent(jobId: row.job, shiftId: row.shift, date: date, throughDate: nil,
                    label: line.label, kind: line.kind, ruleId: line.rule, minutes: line.minutes, cents: try Exact.int64(line.cents),
                    rateCentsPerHour: line.rate))
            }
        }
        return result
    }
}
