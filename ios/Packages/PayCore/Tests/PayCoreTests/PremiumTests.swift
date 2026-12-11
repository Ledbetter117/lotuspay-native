import Foundation
import XCTest
@testable import PayCore

final class PremiumTests: XCTestCase {
    func window(_ id: String, _ pay: String, _ start: Int, _ end: Int) -> PayRule {
        var r = PayRule(id:id,name:id,kind:"time_window")
        r.ratePerHour = pay
        r.windowStartMin = start
        r.windowEndMin = end
        return r
    }

    func testWorkedExamplesAcrossTwoEmployers() {
        var a = job(), b = job("agency",rate:"55")
        let night = window("Night","4",1140,420)
        var weekend = window("Weekend","2.5",0,1440)
        weekend.daysOfWeek = [0,6]
        a.payRules = [night,weekend]
        var charge = PayRule(id:"c",name:"Charge",kind:"tag_hourly")
        charge.tagKey = "charge"; charge.ratePerHour = "2"
        b.payRules = [charge]
        let one = shift("day","2026-11-16","07:00","19:00")
        let two = shift("night","2026-11-20","19:00","07:30")
        var three = shift("agency-day","2026-11-21","08:00","16:30",jobID:b.id,unpaid:30,
                          tags:[.init(tagKey:"Charge",label:"Charge",minutes:120),.init(tagKey:"charge",label:"Charge",minutes:240)])
        assertPay(amount([a,b],[one,two,three]),149_475)
        three.tags.append(.init(tagKey:"flip",label:"Flip"))
        let incomplete = amount([a,b],[one,two,three])
        XCTAssertEqual(incomplete.grossCents,149_475)
        XCTAssertFalse(incomplete.isComplete)
        XCTAssertTrue(incomplete.issues.contains { $0.contains("Flip") && $0.contains(three.id) })
    }

    func testPremiumInRegularRateAndNonStacking() {
        var j = job(rate:"50")
        var night = window("Night","5",1140,420)
        j.payRules = [night]
        let nights = (16...19).map { shift("s\($0)","2026-11-\($0)","19:00","07:00") }
        assertPay(amount([j],nights),286_000)
        night.includeInRegularRate = false
        j.payRules = [night]
        assertPay(amount([j],nights),284_000)
        var flip = PayRule(id:"flip",name:"Flip",kind:"tag_multiplier")
        flip.multiplier = "1.5"; flip.tagKey = "flip"
        flip.exclusionGroup = "premium"; flip.stacking = "replace_lower_in_group"
        night.exclusionGroup = "Premium"; night.stacking = "replace_lower_in_group"
        var tagged = nights[0]
        tagged.tags = [.init(tagKey:" FLIP ",label:"Flip")]
        j.payRules = [flip,night]
        assertPay(amount([j],[tagged]),90_000)
        XCTAssertFalse(amount([j],[tagged]).components.contains { $0.ruleId == night.id })
    }

    func testPremiumWindowsBreakPoliciesAndActualTiming() {
        let evening = window("Evening","3",900,1380)
        let night = window("Night","5",1380,420)
        var j = job()
        j.payRules = [evening,night]
        let long = shift("roster","2026-11-16","19:00","07:00",unpaid:30)
        let unresolved = amount([j],[long])
        XCTAssertFalse(unresolved.isComplete)
        XCTAssertEqual(unresolved.grossCents,46_000)
        XCTAssertTrue(unresolved.issues.contains { $0.contains("Break time needed") && $0.contains("roster") })
        for policy in ["proportional","midpoint"] {
            j.breakWindowPolicy = policy
            let result = amount([j],[long])
            XCTAssertTrue(result.isComplete)
            XCTAssertEqual(result.components.filter { $0.kind == "premium" }.map(\.minutes).reduce(0,+),690)
        }
        j.payRules = [evening]
        let day = shift("day","2026-11-16","07:00","19:30",unpaid:30)
        func premium(_ s: PayShift) -> Int { amount([j],[s]).components.filter { $0.ruleId == "Evening" }.map(\.minutes).reduce(0,+) }
        j.breakWindowPolicy = "proportional"
        XCTAssertEqual(premium(day),259)
        j.breakWindowPolicy = "non_window_first"
        XCTAssertEqual(premium(day),270)
        var actual = day
        actual.timedBreaks = [.init(offsetMinutes:600,minutes:30)]
        XCTAssertEqual(premium(actual),240)
        var majority = window("Majority","4",1140,420)
        majority.windowMode = "majority_shift"
        j.payRules = [majority]
        assertPay(amount([j],[shift("m","2026-11-16","15:00","03:00")]),52_800)
    }

    func testWindowEffectiveDateHolidayAndWeeklySpan() {
        var j = job()
        var holiday = PayRule(id:"h",name:"Holiday",kind:"holiday_date")
        holiday.holidayDates = ["2026-11-21"]; holiday.multiplier = "1.5"
        var continuous = window("weekend","3",1140,420)
        continuous.spanStartDay = 5; continuous.spanEndDay = 1
        var new = window("New rate","1",0,1440)
        new.effectiveDate = "2026-11-21"
        j.payRules = [holiday,continuous,new]
        let friday = shift("friday","2026-11-20","19:00","07:00")
        // 12h base + 7 holiday hours × $20 + 12 weekend hours × $3 + 7 newly eligible hours × $1.
        assertPay(amount([j],[friday]),66_300)
        assertPay(amount([j],[shift("unqualified","2026-11-20","00:00","07:00")]),28_000)
    }

    func testEqualGrossAcrossAmbiguousPremiumComponents() {
        var j = job()
        var day = window("First half","3",420,660)
        day.includeInRegularRate = false
        let late = window("Second half","3",660,900)
        j.payRules = [day,late]
        let result = amount([j],[shift("covered","2026-11-16","07:00","15:00",unpaid:30)])
        assertPay(result,32_250) // 7.5 paid hours × ($40 + $3)
        XCTAssertEqual(result.components.filter { $0.kind == "combined" }.first?.cents,2250)
    }

    func testLegacyAndZonedDST() throws {
        var j = job(), satSun = window("Weekend","2.5",0,1440)
        satSun.daysOfWeek = [0,6]
        j.payRules = [window("Nights","4",1140,420),satSun]
        for (date, last, adjustment, expected) in [("2026-03-07","2026-03-08",-60,51_150),("2026-10-31","2026-11-01",60,60_450)] {
            var s = shift("dst",date,"19:00","07:00")
            s.dstAdjustmentMinutes = adjustment
            assertPay(amount([j],[s],date,last), Int64(expected))
            s.dstAdjustmentMinutes = nil; s.timeZoneID = "America/Chicago"
            assertPay(amount([j],[s],date,last), Int64(expected))
        }
        var fold = shift("fold","2026-11-01","01:30","02:30")
        fold.timeZoneID = "America/Chicago"
        XCTAssertThrowsError(try PayCalendar.elapsedMinutes(fold))
        fold.startFold = 0
        XCTAssertEqual(try PayCalendar.elapsedMinutes(fold),120)
        fold.startFold = 1
        XCTAssertEqual(try PayCalendar.elapsedMinutes(fold),60)
        fold.startFold = 0; fold.endFold = 1; fold.endTime = "01:15"
        XCTAssertEqual(try PayCalendar.elapsedMinutes(fold),45)
        var skipped = shift("gap","2026-03-08","02:30","08:00")
        skipped.timeZoneID = "America/Chicago"
        XCTAssertThrowsError(try PayCalendar.elapsedMinutes(skipped))

        var second = job("float")
        second.employerGroupId = j.employerGroupId
        j.payRules = []
        var firstOccurrence = shift("z-first","2026-11-01","01:00","01:30")
        firstOccurrence.timeZoneID = "America/Chicago"; firstOccurrence.startFold = 0; firstOccurrence.endFold = 0
        var secondOccurrence = firstOccurrence
        secondOccurrence.id = "a-second"; secondOccurrence.jobId = second.id
        secondOccurrence.startFold = 1; secondOccurrence.endFold = 1
        let history = (26...28).map { shift("w\($0)","2026-10-\($0)") } + [shift("w29","2026-10-29","07:00","16:30")]
        let repeated = amount([j,second],history+[secondOccurrence,firstOccurrence],"2026-10-26","2026-11-01")
        assertPay(repeated,163_000)
        let ot = repeated.components.filter { $0.kind == "overtime" }
        XCTAssertEqual(ot.map(\.shiftId),["a-second"])
        XCTAssertTrue(repeated.overlapWarnings.isEmpty)
    }

    func testLegacyTwoMonthNeutralFixtureAndCivilConservation() throws {
        struct Fixture: Decodable { let jobs: [PayJob]; let shifts: [PayShift] }
        let url = try XCTUnwrap(Bundle.module.url(forResource:"ed_2month_fixture",withExtension:"json",subdirectory:"Fixtures"))
        let fixture = try JSONDecoder().decode(Fixture.self,from:Data(contentsOf:url))
        func old(_ a: String, _ b: String) -> PayEstimate {
            PayEngine.legacyEstimate(jobs:fixture.jobs,shifts:fixture.shifts,from:a,through:b)
        }
        // Gross receipts from docs/TE-STRESS-REPORT-20261204.md on the immutable v1 fixture.
        XCTAssertEqual(old("2026-07-01","2026-07-31").grossCents,1_630_589)
        XCTAssertEqual(old("2026-08-01","2026-08-31").grossCents,1_184_442)
        XCTAssertEqual(old("2026-07-01","2026-08-31").grossCents,2_815_031)
        let result = amount(fixture.jobs,fixture.shifts,"2026-07-01","2026-08-31")
        XCTAssertEqual(result.grossCents,2_729_672)
        XCTAssertEqual(result.perJobCents["hosp-travel"],1_350_294)
        let julyPartial = amount(fixture.jobs,fixture.shifts,"2026-07-01","2026-07-31")
        let augustPartial = amount(fixture.jobs,fixture.shifts,"2026-08-01","2026-08-31")
        XCTAssertEqual(julyPartial.grossCents,1_497_814)
        XCTAssertEqual(augustPartial.grossCents,1_221_033)
        XCTAssertEqual(julyPartial.components.filter { $0.shiftId == "ed-20-m1a" && $0.isGuaranteedMinimum }.map(\.cents),[35_325])
        XCTAssertEqual(augustPartial.components.filter { $0.shiftId == "ed-20-m1a" && $0.isGuaranteedMinimum }.map(\.cents),[51_025])
        XCTAssertEqual(result.components.filter { $0.shiftId == "ed-25-m2a" && $0.kind == "overtime" }.map(\.cents).reduce(0,+),17_941)
        let located = fixture.shifts.map { original -> PayShift in
            var s = original
            if s.id == "ed-20-m1a" { s.timedBreaks = [.init(offsetMinutes:300,minutes:30)] }
            return s
        }
        let locatedResult = amount(fixture.jobs,located,"2026-07-01","2026-08-31")
        XCTAssertEqual(locatedResult.grossCents,2_752_099)
        XCTAssertEqual(locatedResult.issues,["ed-22-m1b: Float rule not set."])
        // 273,787.5 eligible cents × 630 OT minutes / (2 × 3,480 paid minutes) = 24,782.489... cents.
        let rural = locatedResult.components.filter { $0.jobId == "hosp-rural" && $0.kind == "overtime" && ("2026-07-06"..."2026-07-19").contains($0.date) }
        XCTAssertEqual(rural.map(\.cents).reduce(0,+),24_782)
        XCTAssertTrue(result.issues.contains { $0.lowercased().contains("float") })
        XCTAssertEqual(result.components.map(\.cents).reduce(0,+),result.grossCents)
        XCTAssertEqual(result.perJobCents.values.reduce(0,+),result.grossCents)
        let worked = fixture.shifts.filter { $0.status == "worked" }
        let timed = worked.map { input -> PayShift in
            var s = input
            if s.unpaidBreakMinutes > 0 { s.timedBreaks = [.init(offsetMinutes:60,minutes:s.unpaidBreakMinutes)] }
            return s
        }
        // Limited part-shift tags have no timing information in v1. Compare the rows with complete inputs.
        let completeTiming = timed.filter { $0.tags.allSatisfy { $0.minutes == nil } }
        let allExact = amount(fixture.jobs,completeTiming,"2026-07-01","2026-08-31")
        let julyExact = amount(fixture.jobs,completeTiming,"2026-07-01","2026-07-31")
        let augustExact = amount(fixture.jobs,completeTiming,"2026-08-01","2026-08-31")
        XCTAssertEqual(allExact.grossCents,julyExact.grossCents+augustExact.grossCents)
    }
}
