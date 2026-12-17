import XCTest
import PayCore
import LotusData
@testable import LotusReports

final class StarterTests: XCTestCase {
    private func roundTrip(_ ledger: Ledger) throws -> Ledger { try Backup.decode(Backup.encode(ledger)) }

    func testMoneyTextAcceptsDollarSignsCommasAndWholeDollars() {
        XCTAssertEqual(MoneyText.canonical("$1,234.5"), "1234.50")
        XCTAssertEqual(MoneyText.canonical(" 40 "), "40.00")
        XCTAssertEqual(MoneyText.canonical("$42.75"), "42.75")
        XCTAssertNil(PayMoney.cents(MoneyText.canonical("forty")))
    }

    func testSampleJobsValidateAndShowEarnedPay() throws {
        var ledger = Ledger()
        SampleLedger.add(to: &ledger, today: "2026-12-09")
        let saved = try roundTrip(ledger)
        XCTAssertEqual(saved.jobs.count, 3)
        XCTAssertTrue(saved.isDemoData)
        XCTAssertTrue(saved.jobs.allSatisfy { $0.name.hasPrefix("Sample") && $0.employer.hasPrefix("Sample") })
        let rows = LocalReports.rows(saved, basis: .earned, on: PayrollDates.day("2026-12-09")!)
        XCTAssertGreaterThan(LocalReports.grossTotal(rows) ?? 0, 0)
        XCTAssertTrue(rows.allSatisfy { $0.issues.isEmpty }, "\(rows.flatMap(\.issues))")
    }

    func testEveryPresetSavesOnceItsAmountIsEntered() throws {
        for preset in DifferentialPreset.all {
            var rule = preset.rule(id: "r-\(preset.id)", effectiveDate: "2026-01-01")
            XCTAssertNotNil(RuleEntry.problem(rule), "\(preset.id) must ask for its amount")
            switch rule.kind {
            case "tag_multiplier": rule.multiplier = "1.5"
            case "flat_shift": rule.flatAmount = "50.00"
            case "holiday_date": rule.ratePerHour = "5.00"; rule.holidayDates = ["2026-12-25"]
            default: rule.ratePerHour = "3.00"
            }
            XCTAssertNil(RuleEntry.problem(rule), preset.id)
            var job = PayJob(id: "j", name: "Unit", employerGroupId: "e", rateHistory: [PayRate(effectiveDate: "2020-01-01", baseRate: "40.00")])
            job.payRules = [rule]
            var ledger = Ledger(); ledger.jobs = [job]
            XCTAssertNoThrow(try roundTrip(ledger), preset.id)
        }
    }

    func testWeekendPresetPaysSaturdayHoursButNotMondayHours() throws {
        var rule = DifferentialPreset.all.first { $0.id == "weekend" }!.rule(id: "w", effectiveDate: "2020-01-01")
        rule.ratePerHour = "3.00"
        var job = PayJob(id: "j", name: "Unit", employerGroupId: "e", rateHistory: [PayRate(effectiveDate: "2020-01-01", baseRate: "40.00")])
        job.payRules = [rule]
        var ledger = Ledger(); ledger.jobs = [job]
        ledger.shifts = [PayShift(id: "sat", jobId: "j", date: "2026-12-05", startTime: "07:00", endTime: "15:00"),
                         PayShift(id: "mon", jobId: "j", date: "2026-12-07", startTime: "07:00", endTime: "15:00")]
        let rows = LocalReports.rows(try roundTrip(ledger), basis: .earned, on: PayrollDates.day("2026-12-15")!)
        XCTAssertEqual(LocalReports.grossTotal(rows), 8 * 4300 + 8 * 4000)
    }

    func testDeletingAJobRemovesEverythingThatNamesIt() throws {
        var ledger = Ledger()
        SampleLedger.add(to: &ledger, today: "2026-12-09")
        ledger.paychecks = [Paycheck(id: "p", jobId: "sample-ed-days", periodStart: "2026-11-30", periodEnd: "2026-12-06",
                                     payday: "2026-12-11", amountType: "gross", actualAmount: "900.00", createdAt: "2026-12-11T00:00:00Z")]
        ledger.netProfile.perJobDeductions["sample-ed-days"] = JobDeductions(preTaxRetirementBps: 0, preTaxFixedPerPeriod: "0.00", postTaxFixedPerPeriod: "0.00")
        let removed = LedgerEdits.deleteJob("sample-ed-days", from: &ledger)
        XCTAssertEqual(removed.shifts, 1)
        XCTAssertEqual(removed.paychecks, 1)
        let saved = try roundTrip(ledger)
        XCTAssertEqual(saved.jobs.map(\.id), ["sample-icu-nights", "sample-per-diem"])
        XCTAssertNil(saved.netProfile.perJobDeductions["sample-ed-days"])
    }

    func testStressLedgerAtValidatorLimitsSavesAndReports() throws {
        let ledger = SampleLedger.stress(today: "2026-12-09")
        XCTAssertEqual([ledger.jobs.count, ledger.shifts.count, ledger.paychecks.count], [50, 5000, 1000])
        let saved = try roundTrip(ledger)
        let day = PayrollDates.day("2026-12-09")!
        var rows: [ReportRow] = []
        measure { rows = LocalReports.rows(saved, basis: .earned, on: day) }
        XCTAssertGreaterThan(LocalReports.grossTotal(rows) ?? 0, 0)
        // An untimed break on an overnight shift that crosses into the weekend changes pay, so the engine asks for its time.
        let issues = rows.flatMap(\.issues)
        XCTAssertTrue(issues.allSatisfy { $0.hasSuffix(": Break time needed") }, "\(issues)")
    }

    func testMoneyTextRejectsAmbiguousCommasAndHandlesUnicodeMinusAndLeadingDot() {
        // Valid US thousands grouping, leading/trailing dots, and signed Unicode minus
        XCTAssertEqual(MoneyText.canonical("1,234.56"), "1234.56")
        XCTAssertEqual(MoneyText.canonical("12,345"), "12345.00")
        XCTAssertEqual(MoneyText.canonical("$1,234,567.8"), "1234567.80")
        XCTAssertEqual(MoneyText.canonical(".50"), "0.50")
        XCTAssertEqual(MoneyText.canonical("$.50"), "0.50")
        XCTAssertEqual(MoneyText.canonical("$.5"), "0.50")
        XCTAssertEqual(MoneyText.canonical("42."), "42.00")
        XCTAssertEqual(MoneyText.canonical("−$8.00", signed: true), "-8.00")
        XCTAssertEqual(MoneyText.canonical("−$1,042.5", signed: true), "-1042.50")
        XCTAssertEqual(MoneyText.canonical("−$.50", signed: true), "-0.50")
        XCTAssertEqual(MoneyText.canonical("-$10.50", signed: true), "-10.50")
        XCTAssertEqual(MoneyText.canonical("+$50", signed: true), "50.00")
        XCTAssertEqual(MoneyText.canonical("-0.00", signed: true), "0.00")

        // Negative values must still fail unsigned parsing
        XCTAssertNil(PayMoney.cents(MoneyText.canonical("−$8.00")))
        XCTAssertNil(PayMoney.cents(MoneyText.canonical("-$8.00")))

        // European decimals and malformed comma groups must NEVER be stripped into 100x inflated numbers
        for invalid in ["40,50", "$40,50", "1,2,3", "1234,567", ",500", "1,234,", "1,234.5,6", ".", "$.", "$$40", "--10"] {
            XCTAssertNil(PayMoney.cents(MoneyText.canonical(invalid)), "Must reject unsigned: \(invalid)")
            XCTAssertNil(PayMoney.cents(MoneyText.canonical(invalid, signed: true), signed: true), "Must reject signed: \(invalid)")
        }
    }

    func testPercentTextFormatsAndValidatesNurseFriendlyPercentages() {
        XCTAssertEqual(PercentText.display(0), "0")
        XCTAssertEqual(PercentText.display(1200), "12")
        XCTAssertEqual(PercentText.display(380), "3.8")
        XCTAssertEqual(PercentText.display(765), "7.65")
        XCTAssertEqual(PercentText.bps("12", in: 0...6000), 1200)
        XCTAssertEqual(PercentText.bps("3.8%", in: 0...2000), 380)
        XCTAssertEqual(PercentText.bps(".5", in: 0...2000), 50)
        XCTAssertEqual(PercentText.bps("", in: 0...6000), 0)
        for bad in ["61", "-1", "12,5", "$12", "12.345", "abc"] {
            XCTAssertNil(PercentText.bps(bad, in: 0...6000), bad)
        }
    }

    func testSampleLedgerProducesCompleteNonZeroPayOnEveryDayOf2026() throws {
        var cursor = PayrollDates.day("2026-01-01")!
        for offset in 0..<365 {
            let day = PayrollDates.shift(cursor, days: offset)
            let ymd = PayrollDates.stamp(day)
            var ledger = Ledger()
            SampleLedger.add(to: &ledger, today: ymd)
            let saved = try roundTrip(ledger)
            let rows = LocalReports.rows(saved, basis: .earned, on: day)
            XCTAssertEqual(rows.count, 3, ymd)
            XCTAssertTrue(rows.allSatisfy { $0.issues.isEmpty }, "\(ymd): \(rows.flatMap(\.issues))")
            XCTAssertTrue(rows.allSatisfy { $0.gross > 0 }, "\(ymd): \(rows.map { "\($0.job.id)=\($0.gross)" })")
            if let monthWindow = rows.first?.windows.first {
                let overlaps = PayEngine.overlapWarnings(shifts: saved.shifts, from: monthWindow.start, through: monthWindow.end)
                XCTAssertTrue(overlaps.isEmpty, "\(ymd): \(overlaps)")
            }
        }
        cursor = PayrollDates.day("2026-12-31")!
        XCTAssertEqual(PayrollDates.stamp(cursor), "2026-12-31")
    }

    func testSampleLedgerGuardsStressInputs50JobCapDateBoundsAndDemoReset() throws {
        // Invalid today or non-positive job counts must never crash with division-by-zero
        XCTAssertTrue(SampleLedger.stress(today: "not-a-date").jobs.isEmpty)
        XCTAssertTrue(SampleLedger.stress(today: "2026-12-13", jobs: 0).jobs.isEmpty)
        XCTAssertTrue(SampleLedger.stress(today: "2026-12-13", jobs: -4).jobs.isEmpty)

        // 50-job cap must never be breached when adding sample jobs to a nearly full ledger
        var populated = Ledger()
        for i in 0..<48 {
            populated.jobs.append(PayJob(id: "real-\(i)", name: "Real \(i)", employerGroupId: "real-\(i)",
                                         rateHistory: [PayRate(effectiveDate: "2020-01-01", baseRate: "45.00")]))
        }
        SampleLedger.add(to: &populated, today: "2026-12-13")
        XCTAssertEqual(populated.jobs.count, 48)
        XCTAssertFalse(populated.isDemoData)
        XCTAssertNoThrow(try roundTrip(populated))

        // Deleting all sample jobs clears isDemoData (both when ledger empties and when real jobs remain)
        var demoOnly = Ledger()
        SampleLedger.add(to: &demoOnly, today: "2026-12-13")
        XCTAssertTrue(demoOnly.isDemoData)
        LedgerEdits.deleteJob("sample-ed-days", from: &demoOnly)
        XCTAssertTrue(demoOnly.isDemoData)
        LedgerEdits.deleteJob("sample-icu-nights", from: &demoOnly)
        XCTAssertTrue(demoOnly.isDemoData)
        LedgerEdits.deleteJob("sample-per-diem", from: &demoOnly)
        XCTAssertFalse(demoOnly.isDemoData)

        var mixed = Ledger()
        SampleLedger.add(to: &mixed, today: "2026-12-13")
        mixed.jobs.append(PayJob(id: "real-job", name: "Harbor", employerGroupId: "real-job",
                                 rateHistory: [PayRate(effectiveDate: "2020-01-01", baseRate: "50.00")]))
        for sampleID in SampleLedger.sampleJobIDs { LedgerEdits.deleteJob(sampleID, from: &mixed) }
        XCTAssertEqual(mixed.jobs.map(\.id), ["real-job"])
        XCTAssertFalse(mixed.isDemoData)

        // LP-42 calendar bounds (1900-01-01, 1900-01-15, 2200-12-28, 2200-12-31) remain valid
        for edge in ["1900-01-01", "1900-01-15", "2200-12-28", "2200-12-31"] {
            var sample = Ledger()
            SampleLedger.add(to: &sample, today: edge)
            let saved = try roundTrip(sample)
            let rows = LocalReports.rows(saved, basis: .earned, on: PayrollDates.day(edge)!)
            XCTAssertTrue(rows.allSatisfy { $0.issues.isEmpty && $0.gross > 0 }, "\(edge): \(rows.flatMap(\.issues))")
        }
        for edge in ["1900-01-01", "2200-12-28"] {
            let stress = SampleLedger.stress(today: edge, jobs: 5, shifts: 200, paychecks: 50)
            XCTAssertNoThrow(try roundTrip(stress), edge)
        }
    }

    func testRuleEntryCatchesAllInvalidPayRuleFormInputsBeforeStorageValidation() {
        var holiday = PayRule(id: "hol", name: "Holiday pay", kind: "holiday_date")
        holiday.ratePerHour = "5.00"
        holiday.holidayDates = [""]
        XCTAssertNotNil(RuleEntry.problem(holiday), "Empty string holidayDates")
        holiday.holidayDates = ["2026-12-25", ""]
        XCTAssertNotNil(RuleEntry.problem(holiday), "Trailing comma holidayDates")
        holiday.holidayDates = ["12/25/2026"]
        XCTAssertNotNil(RuleEntry.problem(holiday), "Non-ISO date")
        holiday.holidayDates = ["2026-02-29"]
        XCTAssertNotNil(RuleEntry.problem(holiday), "Invalid leap date")
        holiday.holidayDates = (0..<61).map { PayrollDates.stamp(PayrollDates.shift(PayrollDates.day("2026-01-01")!, days: $0)) }
        XCTAssertNotNil(RuleEntry.problem(holiday), ">60 holiday dates")
        holiday.holidayDates = ["2026-12-25"]
        XCTAssertNil(RuleEntry.problem(holiday), "Valid holiday date")

        // LP-14 multiplier validation
        holiday.ratePerHour = nil
        holiday.multiplier = ""
        XCTAssertNotNil(RuleEntry.problem(holiday), "Blank total multiplier must fail")
        holiday.multiplier = "0.90"
        XCTAssertNotNil(RuleEntry.problem(holiday), "Multiplier below 1.00 must fail")
        holiday.multiplier = " 1.5 "
        XCTAssertNotNil(RuleEntry.problem(holiday), "Untrimmed multiplier must fail")
        holiday.multiplier = "1.50"
        XCTAssertNil(RuleEntry.problem(holiday), "Valid multiplier")

        // Weekend all 7 days toggled OFF
        var weekend = DifferentialPreset.all.first { $0.id == "weekend" }!.rule(id: "wk", effectiveDate: "2026-01-01")
        weekend.ratePerHour = "3.00"
        weekend.daysOfWeek = []
        XCTAssertNotNil(RuleEntry.problem(weekend), "Empty daysOfWeek")
        weekend.daysOfWeek = [0, 6]
        XCTAssertNil(RuleEntry.problem(weekend))

        // Forbidden tagKey values
        for forbidden in ["__proto__", "constructor", "prototype", "toString"] {
            var tagged = PayRule(id: "t", name: "Tag rule", kind: "tag_hourly")
            tagged.tagKey = forbidden
            tagged.ratePerHour = "2.00"
            XCTAssertNotNil(RuleEntry.problem(tagged), "Forbidden tagKey: \(forbidden)")
        }

        // Field length ceilings (name > 80, sourceNote > 200, exclusionGroup > 60)
        var longName = PayRule(id: "ln", name: String(repeating: "a", count: 81), kind: "tag_hourly")
        longName.tagKey = "charge"; longName.ratePerHour = "2.00"
        XCTAssertNotNil(RuleEntry.problem(longName), "name > 80")

        var longNote = PayRule(id: "sn", name: "Note rule", kind: "tag_hourly")
        longNote.tagKey = "charge"; longNote.ratePerHour = "2.00"
        longNote.sourceNote = String(repeating: "x", count: 201)
        XCTAssertNotNil(RuleEntry.problem(longNote), "sourceNote > 200")
        longNote.sourceNote = String(repeating: "x", count: 200)
        XCTAssertNil(RuleEntry.problem(longNote))
    }

    func testShiftEntryPinsTimeZoneOnlyOnDSTClearsStaleFoldsAndBlocksBlankTags() throws {
        let chicago = try XCTUnwrap(TimeZone(identifier: "America/Chicago"))

        // RED-NEW-02: ordinary daytime & overnight shifts do NOT require timeZoneID and stay v1-exportable
        XCTAssertFalse(ShiftEntry.requiresTimeZone(date: "2026-07-15", startTime: "07:00", endTime: "19:00", in: chicago))
        XCTAssertFalse(ShiftEntry.requiresTimeZone(date: "2026-07-15", startTime: "19:00", endTime: "07:00", in: chicago))

        // Shifts spanning or touching DST transitions/folds DO require timeZoneID
        XCTAssertTrue(ShiftEntry.requiresTimeZone(date: "2026-03-07", startTime: "19:00", endTime: "07:00", in: chicago))
        XCTAssertTrue(ShiftEntry.requiresTimeZone(date: "2026-10-31", startTime: "19:00", endTime: "07:00", in: chicago))
        XCTAssertTrue(ShiftEntry.requiresTimeZone(date: "2026-11-01", startTime: "01:30", endTime: "07:00", in: chicago))
        XCTAssertTrue(ShiftEntry.requiresTimeZone(date: "2026-03-08", startTime: "02:30", endTime: "07:00", in: chicago))

        var ordinary = PayShift(id: "s1", jobId: "j1", date: "2026-07-15", startTime: "07:00", endTime: "19:00")
        ShiftEntry.normalizeTiming(&ordinary, userPinnedTimeZone: false, in: chicago)
        XCTAssertNil(ordinary.timeZoneID)
        var ledger = Ledger()
        ledger.jobs = [PayJob(id: "j1", name: "ED", employerGroupId: "j1", rateHistory: [PayRate(effectiveDate: "2020-01-01", baseRate: "40.00")])]
        ledger.shifts = [ordinary]
        XCTAssertNoThrow(try Backup.encode(ledger, version: 1))

        // LP-50: clearing timeZoneID clears orphan folds; setting timeZoneID clears orphan dstAdjustmentMinutes (including Optional(0))
        var orphanFold = PayShift(id: "s2", jobId: "j1", date: "2026-07-15", startTime: "07:00", endTime: "15:00",
                                  timeZoneID: nil, startFold: 0, endFold: 1)
        ShiftEntry.normalizeTiming(&orphanFold, userPinnedTimeZone: false, in: chicago)
        XCTAssertNil(orphanFold.startFold)
        XCTAssertNil(orphanFold.endFold)
        XCTAssertNil(ShiftEntry.problem(orphanFold))

        var orphanDstZero = PayShift(id: "s3", jobId: "j1", date: "2026-07-15", startTime: "07:00", endTime: "15:00",
                                     dstAdjustmentMinutes: 0, timeZoneID: "America/Chicago")
        ShiftEntry.normalizeTiming(&orphanDstZero, userPinnedTimeZone: true, in: chicago)
        XCTAssertNil(orphanDstZero.dstAdjustmentMinutes)
        XCTAssertNil(ShiftEntry.problem(orphanDstZero))

        // LP-50 / RED-NEW-05: blank custom tagKey, reserved tagKey, and over-length notes are blocked inline
        var blankTag = ordinary
        blankTag.tags = [PayTag(tagKey: "", label: "")]
        XCTAssertNotNil(ShiftEntry.problem(blankTag))

        var protoTag = ordinary
        protoTag.tags = [PayTag(tagKey: "__proto__", label: "Bad")]
        XCTAssertNotNil(ShiftEntry.problem(protoTag))

        var longNotes = ordinary
        longNotes.notes = String(repeating: "n", count: 301)
        XCTAssertNotNil(ShiftEntry.problem(longNotes))
    }

    func testPartialPeriodTakeHomeProratesFixedDeductions() {
        var job = PayJob(id: "j", name: "ICU", employerGroupId: "e", rateHistory: [PayRate(effectiveDate: "2020-01-01", baseRate: "50.00")])
        job.payPeriodCadence = "biweekly"
        job.payPeriodAnchorDate = "2026-11-02"
        var profile = NetProfile(enabled: true, federalWithholdingBps: 0, stateWithholdingBps: 0, includeFica: false)
        profile.perJobDeductions["j"] = JobDeductions(preTaxRetirementBps: 0, preTaxFixedPerPeriod: "100.00", postTaxFixedPerPeriod: "0.00")

        // Whole 14-day period deducts full $100.00; half 7-day partial period prorates to $50.00
        XCTAssertEqual(LocalReports.takeHome(100_000, job: job, profile: profile, from: "2026-11-02", through: "2026-11-15"), 90_000)
        XCTAssertEqual(LocalReports.takeHome(100_000, job: job, profile: profile, from: "2026-11-02", through: "2026-11-08"), 95_000)

        profile.enabled = false
        XCTAssertNil(LocalReports.takeHome(100_000, job: job, profile: profile, from: "2026-11-02", through: "2026-11-08"))
    }
}
