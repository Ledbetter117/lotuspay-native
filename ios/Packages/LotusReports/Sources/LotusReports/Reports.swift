import Foundation
import PayCore
import LotusData

public enum ReportBasis: String, CaseIterable, Sendable {
    case earned = "Earned this month", paid = "Paid this month", period = "Pay period"
}

public struct ReportWindow: Equatable, Sendable {
    public let start: String
    public let end: String
    public let payday: String
}

public enum PayrollDates {
    private static var calendar: Calendar {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        return cal
    }

    public static func day(_ text: String) -> Date? {
        guard PayCalendar.isPayrollDate(text), let days = PayCalendar.dayNumber(text) else { return nil }
        return Date(timeIntervalSince1970: Double(days) * 86_400)
    }

    static func marginDay(_ text: String) -> Date? {
        guard let days = PayCalendar.marginDayNumber(text) else { return nil }
        return Date(timeIntervalSince1970: Double(days) * 86_400)
    }

    public static func stamp(_ date: Date) -> String {
        let p = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", p.year!, p.month!, p.day!)
    }

    public static func today() -> String {
        var cal = calendar
        cal.timeZone = .current
        let p = cal.dateComponents([.year, .month, .day], from: Date())
        return String(format: "%04d-%02d-%02d", p.year!, p.month!, p.day!)
    }

    public static func shift(_ date: Date, days: Int) -> Date {
        calendar.date(byAdding: .day, value: days, to: date)!
    }

    private static func month(_ date: Date) -> (Date, Date) {
        let start = calendar.date(from: calendar.dateComponents([.year, .month], from: date))!
        let next = calendar.date(byAdding: .month, value: 1, to: start)!
        return (start, shift(next, days: -1))
    }

    public static func period(_ job: PayJob, on date: Date) -> ReportWindow? {
        let start, end: Date
        switch job.payPeriodCadence {
        case "weekly", "biweekly":
            guard let anchor = day(job.payPeriodAnchorDate) else { return nil }
            let length = job.payPeriodCadence == "weekly" ? 7 : 14
            let distance = calendar.dateComponents([.day], from: anchor, to: date).day!
            let remainder = (distance % length + length) % length
            start = shift(date, days: -remainder)
            end = shift(start, days: length - 1)
        case "semimonthly":
            let (first,last) = month(date)
            let secondHalf = calendar.component(.day, from: date) >= 16
            start = secondHalf ? shift(first, days: 15) : first
            end = secondHalf ? last : shift(first, days: 14)
        case "monthly":
            (start,end) = month(date)
        default: return nil
        }
        guard (0...31).contains(job.paydayOffsetDays) else { return nil }
        return ReportWindow(start: stamp(start), end: stamp(end), payday: stamp(shift(end, days: job.paydayOffsetDays)))
    }

    public static func windows(_ job: PayJob, basis: ReportBasis, on date: Date) -> [ReportWindow] {
        if basis == .period { return period(job, on: date).map { [$0] } ?? [] }
        let (first,last) = month(date)
        if basis == .earned { return [ReportWindow(start: stamp(first), end: stamp(last), payday: "")] }
        var cursor = shift(first, days: -job.paydayOffsetDays)
        let lastEarned = shift(last, days: -job.paydayOffsetDays)
        var result: [ReportWindow] = []
        while cursor <= lastEarned, let window = period(job, on: cursor), let end = marginDay(window.end) {
            if window.payday >= stamp(first), window.payday <= stamp(last) { result.append(window) }
            cursor = shift(end, days: 1)
        }
        return result
    }

    public static func matchesWholePeriod(_ job: PayJob, from: String, through: String) -> Bool {
        guard let date = day(from), let period = period(job, on: date) else { return false }
        return period.start == from && period.end == through
    }

    // The legacy estimator prorates fixed deductions to 1/10,000 of a paycheck.
    static func periodTenThousandths(_ job: PayJob, window: ReportWindow) -> Int {
        guard var cursor = marginDay(window.start), let last = marginDay(window.end) else { return 0 }
        var result = 0
        while cursor <= last, let pay = period(job, on: cursor), let start = marginDay(pay.start), let end = marginDay(pay.end) {
            let count = calendar.dateComponents([.day], from: cursor, to: min(end, last)).day! + 1
            let length = calendar.dateComponents([.day], from: start, to: end).day! + 1
            result += (count * 10_000 + length / 2) / length
            cursor = shift(end, days: 1)
        }
        return result
    }
}

public struct ReportRow: Sendable {
    public let job: PayJob
    public let windows: [ReportWindow]
    public var gross: Int64 = 0
    public var forecast: Int64 = 0
    public var net: Int64?
    public var issues: [String] = []
    public var forecastIssues: [String] = []
    public var exceedsRange = false
    public var components: [PayComponent] = []
}

public enum LocalReports {
    public static func grossTotal(_ rows: [ReportRow]) -> Int64? {
        var total: Int64 = 0
        for row in rows {
            let added = total.addingReportingOverflow(row.gross)
            guard !added.overflow, !row.exceedsRange else { return nil }
            total = added.partialValue
        }
        return total
    }

    // Gross is already rounded to cents. Splitting quotient and remainder keeps rate multiplication in range.
    private static func bps(_ cents: Int64, _ rate: Int) -> Int64 {
        (cents / 10_000) * Int64(rate) + ((cents % 10_000) * Int64(rate) + 5_000) / 10_000
    }

    public static func takeHome(_ gross: Int64, job: PayJob, profile: NetProfile, periodTenThousandths: Int = 10_000) -> Int64? {
        guard profile.enabled, (0...100_000).contains(periodTenThousandths), (0...6000).contains(profile.federalWithholdingBps),
              (0...2000).contains(profile.stateWithholdingBps) else { return nil }
        let deduction = profile.perJobDeductions[job.id] ?? JobDeductions()
        guard (0...10_000).contains(deduction.preTaxRetirementBps),
              let pre = PayMoney.cents(deduction.preTaxFixedPerPeriod),
              let post = PayMoney.cents(deduction.postTaxFixedPerPeriod) else { return nil }
        guard gross > 0 else { return 0 }
        let fixed = bps(pre, periodTenThousandths), after = bps(post, periodTenThousandths)
        let ficaBase = gross - min(gross, fixed)
        let taxable = max(0, ficaBase - bps(gross, deduction.preTaxRetirementBps))
        let fica = profile.includeFica ? bps(ficaBase, 765) : 0
        let remainder = taxable - bps(taxable, profile.federalWithholdingBps) - bps(taxable, profile.stateWithholdingBps) - fica
        return max(0, remainder - min(after, max(0, remainder)))
    }

    private static func mergedSpans(_ windows: [ReportWindow]) -> [(start: String, end: String)] {
        let sorted = windows.sorted { ($0.start, $0.end) < ($1.start, $1.end) }
        var spans: [(start: String, end: String)] = []
        for window in sorted {
            guard let nextStart = PayrollDates.marginDay(window.start) else { continue }
            if let last = spans.last,
               let lastEnd = PayrollDates.marginDay(last.end),
               nextStart <= PayrollDates.shift(lastEnd, days: 1) {
                if window.end > last.end {
                    spans[spans.count - 1].end = window.end
                }
            } else {
                spans.append((window.start, window.end))
            }
        }
        return spans
    }

    public static func rows(_ ledger: Ledger, basis: ReportBasis, on date: Date) -> [ReportRow] {
        var worked: [String: PayEstimate] = [:], projected: [String: PayEstimate] = [:]
        let hasScheduled = ledger.shifts.contains { $0.status == "scheduled" }
        let jobsByGroup = Dictionary(grouping: ledger.jobs, by: \.employerGroupId)
        let owners = Dictionary(ledger.jobs.map { ($0.id, $0.employerGroupId) }, uniquingKeysWith: { first, _ in first })
        let shiftsByGroup = Dictionary(grouping: ledger.shifts, by: { owners[$0.jobId] ?? "" })
        return ledger.jobs.compactMap { job in
            let windows = PayrollDates.windows(job, basis: basis, on: date)
            var row = ReportRow(job: job, windows: windows)
            for span in mergedSpans(windows) {
                // Evaluate over each contiguous paid union so overnight shifts crossing consecutive paid periods are not clipped twice.
                let key = "\(job.employerGroupId)|\(span.start)|\(span.end)"
                let group = jobsByGroup[job.employerGroupId] ?? [job]
                let shifts = shiftsByGroup[job.employerGroupId] ?? []
                let calculation = worked[key] ?? PayEngine.estimate(jobs: group, shifts: shifts, from: span.start, through: span.end)
                worked[key] = calculation
                let amount = calculation.perJobCents[job.id] ?? 0
                let added = row.gross.addingReportingOverflow(amount)
                if added.overflow { row.exceedsRange = true }
                else { row.gross = added.partialValue }
                row.components += calculation.components.filter { $0.jobId == job.id }
                row.issues += calculation.issues.filter { !row.issues.contains($0) }
                if hasScheduled {
                    let projection = projected[key] ?? PayEngine.forecast(jobs: group, shifts: shifts, from: span.start, through: span.end)
                    projected[key] = projection
                    let addition = row.forecast.addingReportingOverflow((projection.perJobCents[job.id] ?? 0) - amount)
                    if addition.overflow { row.forecastIssues.append("The forecast exceeds the supported cent total.") }
                    else { row.forecast = addition.partialValue }
                    row.forecastIssues += projection.issues.filter { !row.forecastIssues.contains($0) }
                }
            }
            if row.exceedsRange { row.issues.append("This report exceeds the supported cent total.") }
            if row.issues.isEmpty {
                let scale = basis == .earned ? windows.reduce(0) { $0 + PayrollDates.periodTenThousandths(job, window: $1) } : windows.count * 10_000
                row.net = takeHome(row.gross, job: job, profile: ledger.netProfile, periodTenThousandths: scale)
            }
            if job.archived == true && row.components.isEmpty && row.forecast == 0 { return nil }
            return row
        }
    }
}
