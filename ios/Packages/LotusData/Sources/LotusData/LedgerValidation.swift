import Foundation
import PayCore

private func require(_ condition: Bool, _ message: String) throws {
    guard condition else { throw BackupError.invalid(message) }
}

private let reservedIDs: Set<String> = [
    "__proto__", "constructor", "prototype", "toString", "valueOf", "hasOwnProperty",
    "isPrototypeOf", "propertyIsEnumerable", "toLocaleString"
]

private func validID(_ id: String, maximum: Int = 80) -> Bool {
    (1...maximum).contains(id.utf16.count) && id == id.trimmingCharacters(in: .whitespacesAndNewlines)
        && !reservedIDs.contains(id)
}

private func validTag(_ key: String) -> Bool {
    (1...60).contains(key.utf16.count) &&
        !reservedIDs.contains(key.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
}

private func fits(_ text: String?, _ limit: Int) -> Bool { (text?.utf16.count ?? 0) <= limit }
private func named(_ text: String, _ limit: Int) -> Bool { !text.isEmpty && fits(text, limit) }
private func validMoney(_ text: String, signed: Bool = false) -> Bool {
    text == text.trimmingCharacters(in: .whitespacesAndNewlines) && PayMoney.cents(text, signed: signed) != nil
}
private func unique<T: Hashable>(_ values: [T]) -> Bool { Set(values).count == values.count }
private func dateRange(_ start: String, _ end: String) -> Bool {
    PayCalendar.isPayrollDate(start) && PayCalendar.isPayrollDate(end) && start <= end
}
private func within(_ n: Int?, _ range: ClosedRange<Int>) -> Bool { n.map(range.contains) ?? true }

extension Ledger {
    func validate() throws {
        try require(revision >= 0 && defaultState.utf16.count == 2, "Invalid revision or default state.")
        try require(["lotus-dawn", "lavender-lotus", "jade-pond", "moonlit-lotus"].contains(theme), "Invalid theme.")
        try require(jobs.count <= 50 && shifts.count <= 5000 && paychecks.count <= 1000, "Too many jobs, shifts, or paychecks.")
        let jobIDs = Set(jobs.map(\.id))
        try require(jobIDs.count == jobs.count && unique(shifts.map(\.id)) && unique(paychecks.map(\.id)),
                    "Duplicate job, shift, or paycheck identifier.")
        for job in jobs { try validateJob(job) }
        for shift in shifts {
            try require(jobIDs.contains(shift.jobId), "A shift references an unknown job.")
            try validateShift(shift)
        }
        for check in paychecks {
            try require(validID(check.id) && jobIDs.contains(check.jobId), "Invalid paycheck ID or unknown job.")
            try require(dateRange(check.periodStart, check.periodEnd) && PayCalendar.isPayrollDate(check.payday),
                        "Invalid paycheck period or payday.")
            try require(["gross", "net"].contains(check.amountType) && validMoney(check.actualAmount, signed: true),
                        "Invalid paycheck amount or comparison basis.")
            try require(fits(check.notes, 300) && named(check.createdAt, 64), "Invalid paycheck note or creation time.")
        }
        try require(["single", "married_joint", "head_of_household"].contains(netProfile.filingStatus) &&
                    (0...6000).contains(netProfile.federalWithholdingBps) && (0...2000).contains(netProfile.stateWithholdingBps),
                    "Invalid filing status or withholding percentage.")
        for (jobID, deduction) in netProfile.perJobDeductions {
            try require(jobIDs.contains(jobID), "A deduction references an unknown job.")
            try require((0...10000).contains(deduction.preTaxRetirementBps) &&
                        validMoney(deduction.preTaxFixedPerPeriod) && validMoney(deduction.postTaxFixedPerPeriod),
                        "Invalid deduction amount or retirement percentage.")
        }

        try require(historicalEstimates.count <= 5000 && corrections.count <= 5000 &&
                    unique(historicalEstimates.map(\.id)) && unique(corrections.map(\.id)), "Duplicate or excessive audit records.")
        for estimate in historicalEstimates {
            try validateAudit(id: estimate.id, group: estimate.employerGroupId, from: estimate.periodStart,
                              through: estimate.periodEnd, shifts: estimate.shiftIDs)
            try require(named(estimate.origin, 200) && named(estimate.ruleVersion, 200), "An estimate is missing its provenance.")
        }
        for correction in corrections {
            try validateAudit(id: correction.id, group: correction.employerGroupId, from: correction.periodStart,
                              through: correction.periodEnd, shifts: correction.shiftIDs)
            try require(named(correction.origin, 200) && named(correction.reason, 500) &&
                        named(correction.oldRuleVersion, 200) && named(correction.newRuleVersion, 200),
                        "A correction is missing its reason or rule version.")
        }
    }

    private func validateAudit(id: String, group: String, from: String, through: String, shifts: [String]) throws {
        // Audit references identify the inputs at import time and survive later shift edits or deletion.
        try require(validID(id, maximum: 160) && validID(group) && dateRange(from, through) &&
                    shifts.count <= 5000 && unique(shifts) && shifts.allSatisfy { validID($0) }, "Invalid historical record.")
    }
}

private func validateJob(_ job: PayJob) throws {
    try require(validID(job.id) && validID(job.employerGroupId), "Invalid job or employer group identifier.")
    try require(named(job.name, 80) && named(job.employer, 80) && fits(job.facility, 80) && fits(job.role, 80) &&
                fits(job.employmentType, 40) && fits(job.colorSwatchId, 40) && job.state.utf16.count == 2, "Invalid job details.")
    let hex = job.colorHex.utf8
    try require(hex.count == 7 && hex.first == 35 && hex.dropFirst().allSatisfy {
        (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0)
    }, "Invalid job color.")
    try require((1...50).contains(job.rateHistory.count) && unique(job.rateHistory.map(\.effectiveDate)), "Duplicate or missing rate dates.")
    for rate in job.rateHistory {
        try require(PayCalendar.isPayrollDate(rate.effectiveDate) && validMoney(rate.baseRate) && fits(rate.note, 120),
                    "Invalid effective date, rate, or note in rate history.")
    }
    try require(["weekly", "biweekly", "semimonthly", "monthly"].contains(job.payPeriodCadence) &&
                PayCalendar.isPayrollDate(job.payPeriodAnchorDate) && (0...31).contains(job.paydayOffsetDays) &&
                (0...6).contains(job.workweekStartDay), "Invalid pay period or workweek.")
    try require(["flsa_40", "healthcare_8_80", "california_daily", "none"].contains(job.overtimePolicy) &&
                ["non_window_first", "proportional", "midpoint"].contains(job.breakWindowPolicy), "Invalid overtime or break policy.")
    try require(job.payRules.count <= 60 && unique(job.payRules.map(\.id)), "Duplicate or excessive pay rules on a job.")
    for rule in job.payRules {
        try require(validID(rule.id) && named(rule.name, 80) &&
                    ["time_window", "tag_hourly", "tag_multiplier", "holiday_date", "flat_shift"].contains(rule.kind) &&
                    (rule.tagKey.map(validTag) ?? true), "Invalid pay rule identifier, kind, or tag.")
        try require([rule.ratePerHour, rule.flatAmount].compactMap { $0 }.allSatisfy { validMoney($0) } &&
                    (rule.multiplier.map { $0 == $0.trimmingCharacters(in: .whitespacesAndNewlines) &&
                        PayMoney.multiplierBps($0) != nil } ?? true), "Invalid pay rule rate, flat amount, or multiplier.")
        if let days = rule.daysOfWeek {
            try require((1...7).contains(days.count) && unique(days) && days.allSatisfy { (0...6).contains($0) },
                        "Invalid or duplicate day in a pay rule.")
        }
        try require(within(rule.windowStartMin, 0...1439) && within(rule.windowEndMin, 0...1440) &&
                    within(rule.spanStartDay, 0...6) && within(rule.spanEndDay, 0...6) &&
                    ((rule.spanStartDay == nil) == (rule.spanEndDay == nil)) &&
                    (rule.spanStartDay != nil || (rule.windowStartMin == nil) == (rule.windowEndMin == nil)),
                    "Invalid pay rule window.")
        try require(rule.windowMode.map { ["exact_overlap", "majority_shift"].contains($0) } ?? true, "Invalid window mode.")
        if let days = rule.holidayDates {
            try require(days.count <= 60 && days.allSatisfy(PayCalendar.isPayrollDate), "Invalid holiday dates.")
        }
        try require(["stack", "replace_lower_in_group"].contains(rule.stacking) && fits(rule.exclusionGroup, 60) &&
                    (rule.effectiveDate.map(PayCalendar.isPayrollDate) ?? true) && fits(rule.sourceNote, 200),
                    "Invalid stacking, effective date, or source note.")
    }
}

private func validateShift(_ shift: PayShift) throws {
    try require(validID(shift.id) && PayCalendar.isPayrollDate(shift.date) &&
                PayCalendar.clockMinutes(shift.startTime) != nil && PayCalendar.clockMinutes(shift.endTime, allow2400: true) != nil,
                "Invalid shift ID, date, or clock time.")
    try require((0...480).contains(shift.unpaidBreakMinutes) && within(shift.dstAdjustmentMinutes, -120...120) &&
                ["worked", "scheduled", "cancelled"].contains(shift.status) && fits(shift.notes, 300), "Invalid shift details.")
    try require(shift.tags.count <= 20 && shift.tags.allSatisfy {
        validTag($0.tagKey) && named($0.label, 60) && within($0.minutes, 0...1440)
    }, "Invalid shift tags or tagged minutes.")
    if shift.timeZoneID != nil || shift.startFold != nil || shift.endFold != nil || shift.timedBreaks != nil {
        try require(within(shift.startFold, 0...1) && within(shift.endFold, 0...1) &&
                    ((shift.startFold == nil && shift.endFold == nil) || shift.timeZoneID != nil) &&
                    (shift.timedBreaks?.count ?? 0) <= 480, "Invalid native timing details.")
    }
    try PayEngine.validateBreaks(shift)
}
