import PayCore

enum Migration {
    static let legacyRules = "web-\(PayEngine.legacySource)/start-date-workweek"
    static let nativeRules = "\(PayEngine.ruleVersion)/civil-workweek"

    /// Compare both complete weeks around each imported, worked FLSA shift that crosses a week boundary.
    static func reconstruct(in ledger: inout Ledger) -> [String] {
        let byGroup = Dictionary(grouping: ledger.jobs, by: \.employerGroupId)
        let groupForJob = Dictionary(uniqueKeysWithValues: ledger.jobs.map { ($0.id, $0.employerGroupId) })
        let worked = Dictionary(grouping: ledger.shifts.filter { $0.status == "worked" }) { groupForJob[$0.jobId]! }
        var warnings: [String] = []
        for group in byGroup.keys.sorted() {
            guard let jobs = byGroup[group], let shifts = worked[group],
                  let policy = jobs.first(where: { $0.archived != true }) ?? jobs.first,
                  policy.overtimePolicy == "flsa_40" else { continue }
            var starts = Set<Int>()
            for shift in shifts {
                guard let start = PayCalendar.clockMinutes(shift.startTime),
                      let end = PayCalendar.clockMinutes(shift.endTime, allow2400: true),
                      end > 0, end <= start, let day = PayCalendar.dayNumber(shift.date) else { continue }
                let nextWeekday = ((day + 5) % 7 + 7) % 7
                if nextWeekday == policy.workweekStartDay { starts.insert(day - 6) }
            }
            var windows: [ClosedRange<Int>] = []
            for start in starts.sorted() {
                let end = start + 13
                if let last = windows.last, start <= last.upperBound {
                    windows[windows.count - 1] = last.lowerBound...end
                } else {
                    windows.append(start...end)
                }
            }
            for window in windows {
                let from = max(PayCalendar.ymd(window.lowerBound), "1900-01-01")
                let through = min(PayCalendar.ymd(window.upperBound), "2200-12-31")
                // Include the eve of the first day for a shift that may carry paid minutes into it.
                let prior = PayCalendar.ymd(window.lowerBound - 1)
                let inputs = shifts.filter { $0.date >= prior && $0.date <= through }
                let old = PayEngine.legacyEstimate(jobs: jobs, shifts: inputs, from: from, through: through)
                let current = PayEngine.estimate(jobs: jobs, shifts: inputs, from: from, through: through)
                guard old.isComplete && current.isComplete else {
                    warnings.append("A workweek correction for \(from) through \(through) needs more information.")
                    warnings.append(contentsOf: Array(Set(old.issues + current.issues)).sorted())
                    continue
                }
                guard old.grossCents != current.grossCents else { continue }
                let shiftIDs = inputs.filter { $0.date >= from || $0.endTime <= $0.startTime && $0.endTime != "00:00" }
                    .map(\.id).sorted()
                ledger.corrections.append(PayCorrection(
                    id: "workweek-\(from)-\(group)", employerGroupId: group, periodStart: from,
                    periodEnd: through, shiftIDs: shiftIDs, oldCents: old.grossCents, newCents: current.grossCents,
                    reason: "A worked shift crossed the employer’s workweek boundary. The earlier rule assigned it to its start date.",
                    origin: "reconstructed", oldRuleVersion: legacyRules, newRuleVersion: nativeRules))
            }
        }
        return warnings
    }
}
