import Foundation
import XCTest
import PayCore
import LotusData
@testable import LotusReports

final class ReportTests: XCTestCase {
    private func job(_ cadence: String = "weekly") -> PayJob {
        var j = PayJob(id: "j", name: "Test unit", employerGroupId: "e", rateHistory: [PayRate(effectiveDate: "2020-01-01", baseRate: "40.00")])
        j.payPeriodCadence = cadence
        j.payPeriodAnchorDate = "2026-11-16"
        j.paydayOffsetDays = 5
        return j
    }

    func testPayrollDateRejectsNormalizingCalendarErrors() {
        XCTAssertNil(PayrollDates.day("2026-02-29"))
        XCTAssertNil(PayrollDates.day("2026-1-02"))
        XCTAssertNotNil(PayrollDates.day("2024-02-29"))
    }

    func testPeriodBeforeAnchorAndLeapSemimonth() {
        let before = PayrollDates.period(job("biweekly"), on: PayrollDates.day("2026-11-15")!)
        XCTAssertEqual(before?.start, "2026-11-02")
        XCTAssertEqual(before?.end, "2026-11-15")
        XCTAssertEqual(before?.payday, "2026-11-20")
        XCTAssertEqual(PayrollDates.period(job("semimonthly"), on: PayrollDates.day("2024-02-18")!)?.end, "2024-02-29")
    }

    func testDecemberPaidIncludesNovemberWorkAndExcludesJanuaryPayday() {
        let periods = PayrollDates.windows(job(), basis: .paid, on: PayrollDates.day("2026-12-15")!)
        XCTAssertEqual(periods.first?.start, "2026-11-23")
        XCTAssertEqual(periods.last?.end, "2026-12-20")
        XCTAssertEqual(periods.map(\.payday), ["2026-12-04","2026-12-11","2026-12-18","2026-12-25"])
    }

    func testOptInNetUsesFicaBeforeRetirementAndAfterFixedBenefits() {
        var p = NetProfile()
        XCTAssertNil(LocalReports.takeHome(100_000, job: job(), profile: p))
        p.enabled = true; p.federalWithholdingBps = 1000; p.stateWithholdingBps = 0
        p.perJobDeductions["j"] = JobDeductions(preTaxRetirementBps: 1000, preTaxFixedPerPeriod: "50.00", postTaxFixedPerPeriod: "25.00")
        // 1000 - 100 - 50 - 85 - 72.68 - 25 = 667.32.
        XCTAssertEqual(LocalReports.takeHome(100_000, job: job(), profile: p), 66_732)
        XCTAssertEqual(LocalReports.takeHome(0, job: job(), profile: p), 0)
    }

    func testEarnedAndPaidAreDifferentAndGrossAndActualStayIndependent() {
        var l = Ledger()
        l.jobs = [job()]
        l.shifts = [PayShift(id: "s", jobId: "j", date: "2026-11-27", startTime: "07:00", endTime: "15:00")]
        l.paychecks = [Paycheck(id: "c", jobId: "j", periodStart: "2026-11-23", periodEnd: "2026-11-29",
                                payday: "2026-12-04", amountType: "gross", actualAmount: "300.00")]
        let date = PayrollDates.day("2026-12-10")!
        XCTAssertEqual(LocalReports.rows(l, basis: .earned, on: date).first?.gross, 0)
        XCTAssertEqual(LocalReports.rows(l, basis: .paid, on: date).first?.gross, 32_000)
        XCTAssertEqual(l.paychecks[0].actualAmount, "300.00")
    }

    func testMissingScheduledRuleDoesNotMarkWorkedPayIncomplete() {
        var ledger = Ledger()
        ledger.jobs = [job()]
        ledger.shifts = [
            PayShift(id: "worked", jobId: "j", date: "2026-11-16", startTime: "07:00", endTime: "15:00"),
            PayShift(id: "later", jobId: "j", date: "2026-11-17", startTime: "07:00", endTime: "15:00",
                     tags: [PayTag(tagKey: "float", label: "Float")], status: "scheduled")
        ]
        let report = LocalReports.rows(ledger, basis: .earned, on: PayrollDates.day("2026-11-20")!).first!
        XCTAssertEqual(report.gross, 32_000)
        XCTAssertTrue(report.issues.isEmpty)
        XCTAssertFalse(report.forecastIssues.isEmpty)
    }

    func testPartialEarnedMonthDeductionScaleAndBoundedCombinedGross() {
        let j = job()
        let month = PayrollDates.windows(j, basis: .earned, on: PayrollDates.day("2026-11-20")!).first!
        XCTAssertEqual(PayrollDates.periodTenThousandths(j, window: month), 42_858)
        var first = ReportRow(job: j, windows: [])
        first.gross = .max
        var second = ReportRow(job: j, windows: [])
        second.gross = 1
        XCTAssertNil(LocalReports.grossTotal([first, second]))
        XCTAssertEqual(LocalReports.grossTotal([second]), 1)
    }

    func testNativeRuleEntryRejectsUntaggedAwardAndReplacesOldMultiplier() throws {
        var rule = PayRule(id: "award", name: "Charge award", kind: "flat_shift")
        rule.flatAmount = "100.00"
        XCTAssertNotNil(RuleEntry.problem(rule))
        rule.tagKey = "charge"
        XCTAssertNil(RuleEntry.problem(rule))

        RuleEntry.changeKind(&rule, to: "tag_multiplier")
        rule.multiplier = "1.50"
        RuleEntry.changeKind(&rule, to: "time_window")
        XCTAssertNil(rule.multiplier)
        XCTAssertNil(rule.tagKey)
        rule.ratePerHour = "3.00"
        rule.windowStartMin = 420; rule.windowEndMin = 900
        XCTAssertNil(RuleEntry.problem(rule))
        var j = job()
        j.payRules = [rule]
        let s = PayShift(id: "day", jobId: j.id, date: "2026-11-16", startTime: "07:00", endTime: "15:00")
        let pay = PayEngine.estimate(jobs: [j], shifts: [s], from: s.date, through: s.date)
        XCTAssertTrue(pay.isComplete)
        XCTAssertEqual(pay.grossCents, 34_400)
    }

    func testOversizedPastedTimeAndBreaksRemainEditableWithoutArithmeticTraps() {
        var shift = PayShift(id: "s", jobId: "j", date: "2026-11-16", startTime: "07:00", endTime: "15:00", unpaidBreakMinutes: 30)
        XCTAssertNil(PayCalendar.clockMinutes("9223372036854775807:00", allow2400: true))
        shift.timedBreaks = [TimedBreak(offsetMinutes: .max, minutes: .max)]
        XCTAssertNil(ShiftEntry.nextBreak(for: shift))
        shift.timedBreaks = [TimedBreak(offsetMinutes: 0, minutes: .min)]
        XCTAssertNil(ShiftEntry.nextBreak(for: shift))
        shift.timedBreaks = [TimedBreak(offsetMinutes: 100, minutes: 10)]
        XCTAssertEqual(ShiftEntry.nextBreak(for: shift), TimedBreak(offsetMinutes: 0, minutes: 20))
        shift.unpaidBreakMinutes = .max
        XCTAssertNil(ShiftEntry.nextBreak(for: shift))
    }

    func testOnlyAnEmptyTagDurationExpandsToTheWholeShift() throws {
        XCTAssertNil(try ShiftEntry.eligibleMinutes(""))
        XCTAssertEqual(try ShiftEntry.eligibleMinutes("60"), 60)
        XCTAssertEqual(try ShiftEntry.eligibleMinutes("0"), 0)
        for input in ["1,200", "60m", "1500", "-1", "9223372036854775807"] {
            XCTAssertThrowsError(try ShiftEntry.eligibleMinutes(input), input)
        }
    }

    func testSharedConformanceReportVectors() throws {
        struct Suite: Decodable { let reportVectors: [Vec] }
        struct Vec: Decodable {
            let id: String
            let finding: String
            let fixturePath: String?
            let basis: String
            let onDate: String
            let jobs: [PayJob]?
            let shifts: [PayShift]?
            let expectedGrossTotal: Int64
            let expectedPaydays: [String]?
            let expectedRows: [ExpectedRow]
        }
        struct ExpectedRow: Decodable {
            let jobId: String
            let gross: Int64
            let forecast: Int64
            let net: Int64?
        }

        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let vectorsURL = repoRoot.appendingPathComponent("conformance").appendingPathComponent("vectors.json")
        let suite = try JSONDecoder().decode(Suite.self, from: Data(contentsOf: vectorsURL))
        XCTAssertGreaterThanOrEqual(suite.reportVectors.count, 4)

        for vec in suite.reportVectors {
            var ledger = Ledger()
            if let fixturePath = vec.fixturePath {
                let fixtureURL = repoRoot.appendingPathComponent(fixturePath)
                ledger = try Backup.decode(Backup.read(from: fixtureURL))
            } else {
                ledger.jobs = vec.jobs ?? []
                ledger.shifts = vec.shifts ?? []
            }
            let basis: ReportBasis = vec.basis == "paid" ? .paid : (vec.basis == "earned" ? .earned : .period)
            let onDate = try XCTUnwrap(PayrollDates.day(vec.onDate), vec.id)
            let rows = LocalReports.rows(ledger, basis: basis, on: onDate)
            XCTAssertEqual(LocalReports.grossTotal(rows), vec.expectedGrossTotal, "[\(vec.finding)] \(vec.id) grossTotal")
            for exp in vec.expectedRows {
                let row = try XCTUnwrap(rows.first(where: { $0.job.id == exp.jobId }), "[\(vec.finding)] \(vec.id) missing \(exp.jobId)")
                XCTAssertEqual(row.gross, exp.gross, "[\(vec.finding)] \(vec.id) \(exp.jobId) gross")
                XCTAssertEqual(row.forecast, exp.forecast, "[\(vec.finding)] \(vec.id) \(exp.jobId) forecast")
                XCTAssertEqual(row.net, exp.net, "[\(vec.finding)] \(vec.id) \(exp.jobId) net")
            }
            if let expectedPaydays = vec.expectedPaydays {
                let windows = PayrollDates.windows(ledger.jobs[0], basis: basis, on: onDate)
                XCTAssertEqual(windows.map(\.payday), expectedPaydays, "[\(vec.finding)] \(vec.id) paydays")
            }
        }
    }
}
