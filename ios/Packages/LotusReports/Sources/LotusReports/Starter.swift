import Foundation
import PayCore
import LotusData

/// Dollar text as people type it ("$1,250.5", "$.50", "−$8.00") made safe for the strict money parser.
/// Ambiguous or non-US comma separators ("40,50", "1,2,3") are left intact so validation rejects them.
public enum MoneyText {
    public static func cleaned(_ text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }

        var s = trimmed[...]
        func skipSpaces() {
            while let first = s.first, first.isWhitespace { s = s.dropFirst() }
        }
        func takeSign() -> Character? {
            guard let first = s.first else { return nil }
            if first == "-" || first == "\u{2212}" { s = s.dropFirst(); return "-" }
            if first == "+" { s = s.dropFirst(); return "+" }
            return nil
        }

        var sign = takeSign()
        skipSpaces()
        if s.first == "$" {
            s = s.dropFirst()
            skipSpaces()
            if sign == nil {
                sign = takeSign()
                skipSpaces()
            }
        }

        guard !s.isEmpty else { return trimmed }
        let parts = s.split(separator: ".", omittingEmptySubsequences: false)
        guard (1...2).contains(parts.count) else { return trimmed }

        let rawWhole = parts[0]
        let rawFrac = parts.count == 2 ? parts[1] : nil
        func isAsciiDigits(_ sub: Substring) -> Bool {
            !sub.isEmpty && sub.utf8.allSatisfy { (48...57).contains($0) }
        }

        let whole: String
        if rawWhole.isEmpty {
            guard let rawFrac, isAsciiDigits(rawFrac) else { return trimmed }
            whole = "0"
        } else if rawWhole.contains(",") {
            let groups = rawWhole.split(separator: ",", omittingEmptySubsequences: false)
            guard groups.count >= 2,
                  (1...3).contains(groups[0].count), isAsciiDigits(groups[0]),
                  groups.dropFirst().allSatisfy({ $0.count == 3 && isAsciiDigits($0) }) else {
                return trimmed
            }
            whole = groups.joined()
        } else {
            guard isAsciiDigits(rawWhole) else { return trimmed }
            whole = String(rawWhole)
        }

        let signPrefix = sign.map(String.init) ?? ""
        if let rawFrac {
            if rawFrac.isEmpty { return signPrefix + whole }
            guard isAsciiDigits(rawFrac) else { return trimmed }
            return signPrefix + whole + "." + rawFrac
        }
        return signPrefix + whole
    }

    /// Two-decimal form ("40" -> "40.00"); text that still is not money is returned cleaned so validation names it.
    public static func canonical(_ text: String) -> String {
        canonical(text, signed: false)
    }

    /// Two-decimal form with optional negative amounts ("−$1,042.5" -> "-1042.50" when signed is true).
    public static func canonical(_ text: String, signed: Bool) -> String {
        let plain = cleaned(text)
        guard let cents = PayMoney.cents(plain, signed: signed) else { return plain }
        let sign = cents < 0 ? "-" : ""
        let magnitude = cents.magnitude
        return "\(sign)\(magnitude / 100)." + String(format: "%02d", Int(magnitude % 100))
    }
}

/// Plain percentage conversion for withholding and retirement inputs (12% <-> 1200 basis points).
public enum PercentText {
    public static func display(_ bps: Int) -> String {
        let sign = bps < 0 ? "-" : ""
        let mag = abs(bps)
        let whole = mag / 100
        let frac = mag % 100
        if frac == 0 { return "\(sign)\(whole)" }
        if frac % 10 == 0 { return "\(sign)\(whole).\(frac / 10)" }
        return "\(sign)\(whole)." + String(format: "%02d", frac)
    }

    public static func bps(_ raw: String, in range: ClosedRange<Int>) -> Int? {
        var trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasSuffix("%") {
            trimmed = String(trimmed.dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if trimmed.isEmpty { return range.contains(0) ? 0 : nil }
        guard !trimmed.contains("$"), !trimmed.contains(",") else { return nil }
        let plain = MoneyText.cleaned(trimmed)
        guard let cents = PayMoney.cents(plain), cents >= Int64(range.lowerBound), cents <= Int64(range.upperBound) else {
            return nil
        }
        return Int(cents)
    }
}

public extension LocalReports {
    /// Estimates take-home pay for any inclusive date range, prorating fixed per-period deductions on partial periods.
    static func takeHome(_ gross: Int64, job: PayJob, profile: NetProfile, from start: String, through end: String) -> Int64? {
        guard PayCalendar.isPayrollDate(start), PayCalendar.isPayrollDate(end), start <= end else { return nil }
        let scale = PayrollDates.matchesWholePeriod(job, from: start, through: end)
            ? 10_000
            : PayrollDates.periodTenThousandths(job, window: ReportWindow(start: start, end: end, payday: ""))
        return takeHome(gross, job: job, profile: profile, periodTenThousandths: scale)
    }
}

/// Named differentials that pre-fill the engine's rule kinds. The amount is left for the person to enter.
public struct DifferentialPreset: Sendable {
    public let id: String
    public let title: String
    public let summary: String
    let kind: String
    let tagKey: String?
    let window: (start: Int, end: Int)?
    let days: [Int]?

    public func rule(id: String, effectiveDate: String) -> PayRule {
        var rule = PayRule(id: id, name: title, kind: kind)
        rule.tagKey = tagKey
        if let window { rule.windowStartMin = window.start; rule.windowEndMin = window.end; rule.windowMode = "exact_overlap" }
        rule.daysOfWeek = days
        rule.effectiveDate = effectiveDate
        return rule
    }

    public static let all: [DifferentialPreset] = [
        .init(id: "night", title: "Night shift differential", summary: "Extra dollars per hour for hours worked 7 PM–7 AM.",
              kind: "time_window", tagKey: nil, window: (1140, 420), days: nil),
        .init(id: "evening", title: "Evening differential", summary: "Extra dollars per hour for hours worked 3 PM–11 PM.",
              kind: "time_window", tagKey: nil, window: (900, 1380), days: nil),
        .init(id: "weekend", title: "Weekend differential", summary: "Extra dollars per hour for hours worked on Saturday and Sunday.",
              kind: "time_window", tagKey: nil, window: (0, 1440), days: [0, 6]),
        .init(id: "weekend_package", title: "Weekend package", summary: "Extra dollars per hour on shifts you mark “Weekend package”.",
              kind: "tag_hourly", tagKey: "weekend_package", window: nil, days: nil),
        .init(id: "on_call", title: "On-call pay", summary: "Dollars per hour on shifts you mark “On-call”.",
              kind: "tag_hourly", tagKey: "on_call", window: nil, days: nil),
        .init(id: "call_back", title: "Call-back pay", summary: "Pay multiplier (for example 1.5) on shifts you mark “Call-back”.",
              kind: "tag_multiplier", tagKey: "call_back", window: nil, days: nil),
        .init(id: "charge", title: "Charge differential", summary: "Extra dollars per hour on shifts you mark “Charge”.",
              kind: "tag_hourly", tagKey: "charge", window: nil, days: nil),
        .init(id: "float", title: "Float / flip differential", summary: "Extra dollars per hour on shifts you mark “Float / flip”.",
              kind: "tag_hourly", tagKey: "float", window: nil, days: nil),
        .init(id: "preceptor", title: "Preceptor differential", summary: "Extra dollars per hour on shifts you mark “Preceptor”.",
              kind: "tag_hourly", tagKey: "preceptor", window: nil, days: nil),
        .init(id: "crisis", title: "Emergency / crisis pay", summary: "Extra dollars per hour on shifts you mark “Emergency / crisis”.",
              kind: "tag_hourly", tagKey: "crisis", window: nil, days: nil),
        .init(id: "extra_shift", title: "Extra shift bonus", summary: "A flat dollar bonus on shifts you mark “Extra shift bonus”.",
              kind: "flat_shift", tagKey: "extra_shift", window: nil, days: nil),
        .init(id: "holiday", title: "Holiday pay", summary: "Extra pay for hours worked on the holiday dates you list.",
              kind: "holiday_date", tagKey: nil, window: nil, days: nil),
    ]
}

public enum LedgerEdits {
    /// Removes a job and everything that must name an existing job, so the saved ledger still validates.
    @discardableResult
    public static func deleteJob(_ id: String, from ledger: inout Ledger) -> (shifts: Int, paychecks: Int) {
        let deletedWasSample = ledger.jobs.contains { $0.id == id && SampleLedger.isSampleJob($0) }
        let shifts = ledger.shifts.filter { $0.jobId == id }.count
        let paychecks = ledger.paychecks.filter { $0.jobId == id }.count
        ledger.jobs.removeAll { $0.id == id }
        ledger.shifts.removeAll { $0.jobId == id }
        ledger.paychecks.removeAll { $0.jobId == id }
        ledger.netProfile.perJobDeductions[id] = nil
        if ledger.isDemoData && (ledger.jobs.isEmpty || (deletedWasSample && !ledger.jobs.contains(where: SampleLedger.isSampleJob))) {
            ledger.isDemoData = false
        }
        return (shifts, paychecks)
    }
}

/// Made-up example jobs and shifts. Every name says "Sample" so nobody mistakes them for real employers.
public enum SampleLedger {
    public static let sampleJobIDs: Set<String> = ["sample-ed-days", "sample-icu-nights", "sample-per-diem"]

    public static func isSampleJob(_ job: PayJob) -> Bool {
        sampleJobIDs.contains(job.id) || job.id.hasPrefix("sample-") || job.id.hasPrefix("stress-job-")
    }

    public static func add(to ledger: inout Ledger, today: String) {
        guard let day = PayrollDates.day(today) else { return }
        let minDay = PayrollDates.day("1900-01-01")!
        let maxDay = PayrollDates.day("2200-12-31")!
        let anchorDate = max(minDay, PayrollDates.shift(day, days: -28))
        let anchor = PayrollDates.stamp(anchorDate)
        func offset(_ days: Int) -> String {
            PayrollDates.stamp(min(maxDay, max(minDay, PayrollDates.shift(day, days: days))))
        }
        let dayOfMonth = Int(today.suffix(2)) ?? 3
        let d1: String, d2: String, d3: String
        if dayOfMonth >= 3 {
            d1 = offset(-2); d2 = offset(-1); d3 = offset(0)
        } else if dayOfMonth == 2 {
            d1 = offset(-1); d2 = offset(0); d3 = offset(0)
        } else {
            d1 = offset(0); d2 = offset(1); d3 = offset(1)
        }
        let effective = min("2020-01-01", min(anchor, min(d1, min(d2, d3))))
        func job(_ id: String, _ name: String, _ employer: String, rate: String, cadence: String, overtime: String,
                 color: String, rules: [(String, String)]) -> PayJob {
            var j = PayJob(id: id, name: name, employerGroupId: id, rateHistory: [PayRate(effectiveDate: effective, baseRate: rate)])
            j.employer = employer
            j.payPeriodCadence = cadence
            j.payPeriodAnchorDate = anchor
            j.paydayOffsetDays = 5
            j.overtimePolicy = overtime
            j.colorHex = color
            j.payRules = rules.map { presetID, amount in
                let preset = DifferentialPreset.all.first { $0.id == presetID }!
                var rule = preset.rule(id: "\(id)-\(presetID)", effectiveDate: effective)
                switch rule.kind {
                case "tag_multiplier": rule.multiplier = amount
                case "flat_shift": rule.flatAmount = amount
                default: rule.ratePerHour = amount
                }
                return rule
            }
            return j
        }
        let jobs = [
            job("sample-ed-days", "Sample ED RN · Days", "Sample General Hospital", rate: "42.50", cadence: "biweekly",
                overtime: "flsa_40", color: "#C82D75", rules: [("night", "4.00"), ("weekend", "3.00"), ("charge", "2.00")]),
            job("sample-icu-nights", "Sample ICU RN · Nights", "Sample Valley Medical", rate: "46.00", cadence: "biweekly",
                overtime: "healthcare_8_80", color: "#654296", rules: [("night", "5.00"), ("weekend", "4.00"), ("on_call", "3.00"), ("call_back", "1.5")]),
            job("sample-per-diem", "Sample Per-diem Float", "Sample Staffing Co.", rate: "55.00", cadence: "weekly",
                overtime: "flsa_40", color: "#10685D", rules: [("float", "2.50"), ("extra_shift", "75.00")]),
        ]
        let shifts = [
            PayShift(id: "sample-shift-1", jobId: "sample-ed-days", date: d1, startTime: "07:00", endTime: "19:30", unpaidBreakMinutes: 30,
                     tags: [PayTag(tagKey: "charge", label: "Charge differential")]),
            PayShift(id: "sample-shift-2", jobId: "sample-icu-nights", date: d2, startTime: "19:00", endTime: "07:30", unpaidBreakMinutes: 30,
                     timedBreaks: [TimedBreak(offsetMinutes: 360, minutes: 30)]),
            PayShift(id: "sample-shift-3", jobId: "sample-per-diem", date: d3, startTime: "08:00", endTime: "16:00",
                     tags: [PayTag(tagKey: "float", label: "Float / flip differential"), PayTag(tagKey: "extra_shift", label: "Extra shift bonus")]),
        ]
        let newJobs = jobs.filter { j in !ledger.jobs.contains { $0.id == j.id } }
        let newShifts = shifts.filter { s in !ledger.shifts.contains { $0.id == s.id } }
        guard ledger.jobs.count + newJobs.count <= 50,
              ledger.shifts.count + newShifts.count <= 5000 else { return }
        ledger.jobs += newJobs
        ledger.shifts += newShifts
        if !newJobs.isEmpty || !newShifts.isEmpty || ledger.jobs.contains(where: isSampleJob) {
            ledger.isDemoData = true
        }
    }

    /// A ledger at the validator's limits (50 jobs, 5,000 shifts, 1,000 paychecks) for stress tests.
    public static func stress(today: String, jobs jobCount: Int = 50, shifts shiftCount: Int = 5000, paychecks checkCount: Int = 1000) -> Ledger {
        guard let day = PayrollDates.day(today), jobCount > 0 else { return Ledger() }
        let cappedJobs = min(jobCount, 50)
        let cappedShifts = min(max(0, shiftCount), 5000)
        let cappedChecks = min(max(0, checkCount), 1000)
        var ledger = Ledger()
        add(to: &ledger, today: today)
        let templates = ledger.jobs
        guard !templates.isEmpty else { return Ledger() }
        let minDay = PayrollDates.day("1900-01-01")!
        let maxDay = PayrollDates.day("2200-12-31")!
        let maxPayEnd = PayrollDates.shift(maxDay, days: -5)
        let earliestShift = cappedShifts > 0 ? max(minDay, PayrollDates.shift(day, days: -((cappedShifts - 1) / 4))) : day
        let effective = min("2020-01-01", PayrollDates.stamp(earliestShift))
        ledger.jobs = (0..<cappedJobs).map { i in
            var j = templates[i % templates.count]
            j.id = "stress-job-\(i)"; j.employerGroupId = j.id; j.name = "Stress job \(i)"
            if !j.rateHistory.isEmpty { j.rateHistory[0].effectiveDate = effective }
            j.payRules = j.payRules.map { var r = $0; r.id = "\(j.id)-\(r.id)"; r.effectiveDate = effective; return r }
            return j
        }
        let starts = ["07:00", "19:00", "11:00", "15:00"]
        ledger.shifts = (0..<cappedShifts).map { i in
            let start = starts[i % starts.count]
            let end = start == "19:00" ? "07:00" : (start == "07:00" ? "19:00" : "23:00")
            let shiftDate = max(minDay, PayrollDates.shift(day, days: -(i / 4)))
            return PayShift(id: "stress-shift-\(i)", jobId: "stress-job-\(i % cappedJobs)",
                            date: PayrollDates.stamp(shiftDate),
                            startTime: start, endTime: end, unpaidBreakMinutes: 30,
                            tags: (i % cappedJobs) % templates.count == 0 && i % 3 == 0 ? [PayTag(tagKey: "charge", label: "Charge differential")] : [])
        }
        ledger.paychecks = (0..<cappedChecks).map { i in
            let rawEnd = min(maxPayEnd, PayrollDates.shift(day, days: -(i / 20) * 7))
            let end = max(minDay, rawEnd)
            let start = max(minDay, PayrollDates.shift(end, days: -6))
            let payday = min(maxDay, PayrollDates.shift(end, days: 5))
            return Paycheck(id: "stress-check-\(i)", jobId: "stress-job-\(i % cappedJobs)",
                            periodStart: PayrollDates.stamp(start), periodEnd: PayrollDates.stamp(end),
                            payday: PayrollDates.stamp(payday), amountType: "gross",
                            actualAmount: "1500.00", createdAt: "2026-01-01T00:00:00Z")
        }
        return ledger
    }
}
