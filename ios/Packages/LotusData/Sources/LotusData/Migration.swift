import PayCore

enum Migration {
    static let legacyRules = "web-\(PayEngine.legacySource)/start-date-workweek"
    static let nativeRules = "\(PayEngine.ruleVersion)/civil-workweek"

    private static func positiveMod(_ n: Int, _ divisor: Int) -> Int { (n % divisor + divisor) % divisor }

    /// Compare affected overtime periods around imported, worked overnight shifts.
    static func reconstruct(in ledger: inout Ledger) -> [String] {
        let byGroup = Dictionary(grouping: ledger.jobs, by: \.employerGroupId)
        let groupForJob = Dictionary(uniqueKeysWithValues: ledger.jobs.map { ($0.id, $0.employerGroupId) })
        let worked = Dictionary(grouping: ledger.shifts.filter { $0.status == "worked" }) { groupForJob[$0.jobId]! }
        var warnings: [String] = []
        for group in byGroup.keys.sorted() {
            guard let jobs = byGroup[group], let shifts = worked[group],
                  let policy = jobs.first(where: { $0.archived != true }) ?? jobs.first,
                  ["flsa_40", "california_daily", "healthcare_8_80"].contains(policy.overtimePolicy) else { continue }
            let anchor = policy.overtimePolicy == "healthcare_8_80" ? PayCalendar.dayNumber(policy.payPeriodAnchorDate) : nil
            if policy.overtimePolicy == "healthcare_8_80", anchor == nil { continue }
            var rawWindows: [ClosedRange<Int>] = []
            for shift in shifts {
                guard let start = PayCalendar.clockMinutes(shift.startTime),
                      let end = PayCalendar.clockMinutes(shift.endTime, allow2400: true),
                      end > 0, end <= start, let day = PayCalendar.dayNumber(shift.date) else { continue }
                switch policy.overtimePolicy {
                case "flsa_40":
                    let nextWeekday = positiveMod(day + 5, 7)
                    if nextWeekday == policy.workweekStartDay {
                        let startDay = day - 6
                        rawWindows.append(startDay...(startDay + 13))
                    }
                case "california_daily":
                    let p1 = day - positiveMod(day + 4 - policy.workweekStartDay, 7)
                    let p2 = (day + 1) - positiveMod((day + 1) + 4 - policy.workweekStartDay, 7)
                    rawWindows.append(p1...(p2 + 6))
                case "healthcare_8_80":
                    let a = anchor!
                    let p1 = day - positiveMod(day - a, 14)
                    let p2 = (day + 1) - positiveMod((day + 1) - a, 14)
                    rawWindows.append(p1...(p2 + 13))
                default:
                    break
                }
            }
            rawWindows.sort { ($0.lowerBound, $0.upperBound) < ($1.lowerBound, $1.upperBound) }
            var windows: [ClosedRange<Int>] = []
            for range in rawWindows {
                if let last = windows.last, range.lowerBound <= last.upperBound {
                    windows[windows.count - 1] = last.lowerBound...max(last.upperBound, range.upperBound)
                } else {
                    windows.append(range)
                }
            }
            for window in windows {
                let evalFrom = PayCalendar.ymd(window.lowerBound)
                let evalThrough = PayCalendar.ymd(window.upperBound)
                let from = max(evalFrom, "1900-01-01")
                let through = min(evalThrough, "2200-12-31")
                // Include the eve of the first day for a shift that may carry paid minutes into it.
                let prior = PayCalendar.ymd(window.lowerBound - 1)
                let inputs = shifts.filter { $0.date >= prior && $0.date <= through }
                let old = PayEngine.legacyEstimate(jobs: jobs, shifts: inputs, from: evalFrom, through: evalThrough)
                let current = PayEngine.estimate(jobs: jobs, shifts: inputs, from: evalFrom, through: evalThrough)
                guard old.isComplete && current.isComplete else {
                    warnings.append("A workweek correction for \(from) through \(through) needs more information.")
                    warnings.append(contentsOf: Array(Set(old.issues + current.issues)).sorted())
                    continue
                }
                guard old.grossCents != current.grossCents else { continue }
                let shiftIDs = inputs.filter { $0.date >= from || ($0.endTime <= $0.startTime && $0.endTime != "00:00") }
                    .map(\.id).sorted()
                let reason = policy.overtimePolicy == "flsa_40"
                    ? "A worked shift crossed the employer’s workweek boundary. The earlier rule assigned it to its start date."
                    : "A worked overnight shift crossed a workday or overtime-period boundary. The earlier rule assigned the entire shift to its start date."
                ledger.corrections.append(PayCorrection(
                    id: "workweek-\(from)-\(group)", employerGroupId: group, periodStart: from,
                    periodEnd: through, shiftIDs: shiftIDs, oldCents: old.grossCents, newCents: current.grossCents,
                    reason: reason,
                    origin: "reconstructed", oldRuleVersion: legacyRules, newRuleVersion: nativeRules))
            }
        }
        return warnings
    }
}
