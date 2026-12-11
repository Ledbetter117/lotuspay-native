import Foundation
import XCTest
@testable import PayCore

func job(_ id: String = "unit", rate: String = "40.00", policy: String = "flsa_40") -> PayJob {
    var j = PayJob(id: id, name: id, employerGroupId: id, rateHistory: [.init(effectiveDate: "1900-01-01", baseRate: rate)])
    j.overtimePolicy = policy
    j.payPeriodAnchorDate = "2026-11-16"
    return j
}

func shift(_ id: String, _ date: String, _ start: String = "07:00", _ end: String = "17:00",
           jobID: String = "unit", unpaid: Int = 0, tags: [PayTag] = []) -> PayShift {
    PayShift(id: id, jobId: jobID, date: date, startTime: start, endTime: end, unpaidBreakMinutes: unpaid, tags: tags)
}

func amount(_ jobs: [PayJob], _ shifts: [PayShift], _ from: String = "2026-11-01", _ end: String = "2026-11-30") -> PayEstimate {
    PayEngine.estimate(jobs: jobs, shifts: shifts, from: from, through: end)
}

func assertPay(_ estimate: PayEstimate, _ cents: Int64, file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertTrue(estimate.isComplete, estimate.issues.joined(separator: ", "), file: file, line: line)
    XCTAssertEqual(estimate.grossCents, cents, file: file, line: line)
    XCTAssertEqual(estimate.perJobCents.values.reduce(0,+), cents, file: file, line: line)
    XCTAssertEqual(estimate.components.map(\.cents).reduce(0,+), cents, file: file, line: line)
}

final class WorkweekTests: XCTestCase {
    let baseline = (16...19).map { shift("s\($0)", "2026-11-\($0)") }
    let overnight = shift("night", "2026-11-22", "20:00", "08:00")

    func testEarlierWeekIsPaidBeforeNewWeekBegins() {
        assertPay(amount([job()], baseline), 160_000)
        assertPay(amount([job()], baseline + [overnight]), 216_000)
        assertPay(amount([job()], baseline + [shift("before","2026-11-22","20:00","24:00"),
                                               shift("after","2026-11-23","00:00","08:00")]), 216_000)
        assertPay(amount([job()], baseline + [overnight], "2026-11-16","2026-11-22"), 184_000)
        assertPay(amount([job()], baseline + [overnight], "2026-11-23","2026-11-23"), 32_000)
        assertPay(PayEngine.legacyEstimate(jobs: [job()], shifts: baseline + [overnight], from: "2026-11-16", through: "2026-11-23"), 232_000)
    }

    func testTimedAndUnplacedBreaks() {
        var night = overnight
        night.unpaidBreakMinutes = 30
        let unknown = amount([job()], baseline + [night])
        XCTAssertFalse(unknown.isComplete)
        XCTAssertTrue(unknown.issues.contains { $0.contains("night") && $0.contains("Break time needed") })
        XCTAssertEqual(unknown.grossCents, 206_000)
        XCTAssertEqual(unknown.components.filter { $0.kind == "base" }.map(\.minutes).reduce(0,+), 3090)
        night.timedBreaks = [.init(offsetMinutes: 120, minutes: 30)]
        assertPay(amount([job()], baseline + [night]), 213_000)
        night.timedBreaks = [.init(offsetMinutes: 240, minutes: 30)]
        assertPay(amount([job()], baseline + [night]), 214_000)
        night.timedBreaks = [.init(offsetMinutes: 225, minutes: 30)]
        assertPay(amount([job()], baseline + [night]), 213_500)
        night.timedBreaks = [.init(offsetMinutes: 30, minutes: 10),.init(offsetMinutes: 260, minutes: 20)]
        XCTAssertTrue(amount([job()], baseline + [night]).isComplete)
    }

    func testUnknownPlacementCanBeImmaterial() {
        assertPay(amount([job()], [shift("inside", "2026-11-16", "07:00","15:30",unpaid:30)]), 32_000)
        var night = overnight
        night.unpaidBreakMinutes = 30
        assertPay(amount([job()], [night]), 46_000)
        var midpoint = job()
        midpoint.breakWindowPolicy = "midpoint"
        assertPay(amount([midpoint], baseline + [night]), 214_000)
        let oneDay = amount([job()], [night], "2026-11-22", "2026-11-22")
        XCTAssertFalse(oneDay.isComplete)
    }

    func testSplitWorkdaysRateAndPartialReporting() {
        var raised = job(policy:"california_daily")
        raised.rateHistory.append(PayRate(effectiveDate: "2026-11-23",baseRate:"45"))
        let night = shift("raise","2026-11-22","20:00","08:00")
        assertPay(amount([raised],[night]), 52_000)
        assertPay(amount([raised],[night],"2026-11-23","2026-11-23"), 36_000)
        var unknown = night
        unknown.unpaidBreakMinutes = 30
        XCTAssertFalse(amount([raised],[unknown]).isComplete)
        unknown.timedBreaks = [.init(offsetMinutes:300,minutes:30)]
        assertPay(amount([raised],[unknown]),49_750)
    }

    func testSupportedWireArithmeticAndRoundHalfAwayFromZero() throws {
        XCTAssertEqual(Exact.rounded(-1,2), -1)
        XCTAssertEqual(Exact.rounded(299,200), 1)
        XCTAssertEqual(Exact.rounded(3,2), 2)
        XCTAssertEqual(PayMoney.cents("-0.05",signed:true), -5)
        for invalid in ["-2.00","1e2"," 1","1.005",".10","1.","1000000000"] { XCTAssertNil(PayMoney.cents(invalid)) }
        XCTAssertNil(PayMoney.multiplierBps("0.9"))
        XCTAssertNil(PayMoney.multiplierBps("1000.00"))
        var huge = job(rate:"999999999.99",policy:"none")
        var premium = PayRule(id:"mult",name:"Multiplier",kind:"tag_multiplier")
        premium.multiplier = "999.9999"; premium.tagKey = "m"
        huge.payRules = [premium]
        let result = amount([huge],[shift("huge","2026-11-19","00:00","24:00",tags:[.init(tagKey:"m",label:"M")])])
        // 99,999,999,999 cents × 24 × 999.9999, rounded at the component.
        assertPay(result, 2_399_999_759_976_000)
        let resting = shift("tie","2026-11-30","23:59","00:01")
        let tiny = job(rate:"0.15",policy:"none")
        assertPay(amount([tiny],[resting],"2026-11-30","2026-12-01"),1)
        assertPay(amount([tiny],[resting],"2026-11-30","2026-11-30"),0)
        assertPay(amount([tiny],[resting],"2026-12-01","2026-12-01"),1)
        huge.payRules = (0..<60).map { i in var r = premium; r.id = "r\(i)"; return r }
        let high = (0..<66).map { i in shift("high\(i)","2026-11-19","00:00","24:00",tags:[.init(tagKey:"m",label:"M")]) }
        XCTAssertTrue(amount([huge],high).issues.contains { $0.contains("exceeds the supported cent total") })
    }

    func testInvalidIntervalsDoNotInventHours() throws {
        var night = overnight
        night.unpaidBreakMinutes = 30
        for breaks in [[TimedBreak(offsetMinutes:710,minutes:30)], [.init(offsetMinutes:60,minutes:10)],
                       [.init(offsetMinutes:100,minutes:15),.init(offsetMinutes:110,minutes:15)], [.init(offsetMinutes:Int.max,minutes:30)]] {
            night.timedBreaks = breaks
            XCTAssertThrowsError(try PayEngine.validateBreaks(night))
            XCTAssertFalse(amount([job()],[night]).isComplete)
        }
        XCTAssertFalse(PayCalendar.isPayrollDate("2026-02-29"))
        XCTAssertTrue(PayCalendar.isPayrollDate("2000-02-29"))
        XCTAssertFalse(PayCalendar.isPayrollDate("1900-02-29"))
        XCTAssertFalse(amount([job()],[shift("bad","2026-11-22","24:00","08:00")]).isComplete)
        XCTAssertFalse(amount([job(),job()],[]).isComplete)
        let oversized = shift("legacy-clamp","2026-11-22","07:00","08:00",unpaid:90)
        XCTAssertThrowsError(try PayEngine.validateBreaks(oversized))
        XCTAssertNoThrow(try PayEngine.validateBreaks(oversized,allowLegacyClamping:true))
        XCTAssertFalse(amount([job()],[oversized]).isComplete)
        assertPay(PayEngine.legacyEstimate(jobs:[job()],shifts:[oversized],from:oversized.date,through:oversized.date),0)
    }

    func testPooledWeightedRateAndForecast() {
        let a = job(), days = (16...18).map { shift("s\($0)","2026-11-\($0)","07:00","19:00") }
        var b = job("float",rate:"60")
        var fourth = shift("fourth","2026-11-19","07:00","19:00",jobID:b.id)
        assertPay(amount([a,b],days+[fourth]),216_000)
        b.employerGroupId = a.employerGroupId
        // 36h × $40 + 12h × $60; 8 overtime hours at half the pooled $45 regular rate.
        assertPay(amount([a,b],days+[fourth]),234_000)
        fourth.status = "scheduled"
        assertPay(amount([a,b],days+[fourth]),144_000)
        assertPay(PayEngine.forecast(jobs:[a,b],shifts:days+[fourth],from:"2026-11-16",through:"2026-11-22"),234_000)
        fourth.status = "cancelled"
        assertPay(PayEngine.forecast(jobs:[a,b],shifts:days+[fourth],from:"2026-11-16",through:"2026-11-22"),144_000)
    }

    func testMonthEndMixedRatePremiumAndMissingRate() {
        var j = job()
        var night = PayRule(id:"night",name:"Night",kind:"time_window")
        night.ratePerHour = "4.00"; night.windowStartMin = 1200; night.windowEndMin = 480
        j.payRules = [night]
        j.rateHistory.append(.init(effectiveDate:"2026-12-01",baseRate:"42.00"))
        var s = shift("month-boundary","2026-11-30","20:00","08:00",unpaid:30)
        let unknown = amount([j],[s],"2026-11-30","2026-12-01")
        XCTAssertFalse(unknown.isComplete)
        XCTAssertTrue(unknown.issues.contains { $0.contains(s.id) && $0.contains("Break time needed") })
        XCTAssertEqual(unknown.grossCents,50_100) // ≥3.5h × $40, ≥7.5h × $42 and exactly 11.5 premium hours × $4.
        s.timedBreaks = [.init(offsetMinutes:250,minutes:30)]
        assertPay(amount([j],[s],"2026-11-30","2026-12-01"),52_100)
        assertPay(amount([j],[s],"2026-11-30","2026-11-30"),17_600)
        assertPay(amount([j],[s],"2026-12-01","2026-12-01"),34_500)
        var missing = job()
        missing.rateHistory = [.init(effectiveDate:"2026-12-01",baseRate:"50")]
        let before = amount([missing],[shift("rate-needed","2026-11-20")])
        XCTAssertFalse(before.isComplete)
        XCTAssertTrue(before.issues.contains { $0.contains("rate-needed") && $0.contains("Base rate needed") })
        XCTAssertTrue(before.components.isEmpty)
        missing.overtimePolicy = "custom"
        XCTAssertFalse(amount([missing],[shift("unknown-policy","2026-11-20")]).isComplete)
    }

    func testHospitalAndCaliforniaPolicies() {
        let h = job(policy:"healthcare_8_80")
        let hospital = [16,17,18,23,24,25,26].map { shift("s\($0)","2026-11-\($0)","07:00","19:00") }
        assertPay(amount([h],hospital),392_000)
        let longPeriod = (16...26).map { shift("s\($0)","2026-11-\($0)","07:00","15:00") }
        assertPay(amount([h],longPeriod),368_000)
        let ca = job(policy:"california_daily")
        assertPay(amount([ca],[shift("long","2026-11-16","07:00","21:00")]),72_000)
        let consecutive = (16...21).map { shift("s\($0)","2026-11-\($0)","08:00","14:00") }
        assertPay(amount([ca],consecutive+[shift("last","2026-11-22","08:00","18:00")]),208_000)
        let short = (16...22).map { shift("s\($0)","2026-11-\($0)","08:00","12:00") }
        assertPay(amount([ca],short),112_000)
        var bonusJob = ca, bonus = PayRule(id:"flat",name:"Bonus",kind:"flat_shift")
        bonus.tagKey = "bonus"; bonus.flatAmount = "80.00"
        bonusJob.payRules = [bonus]
        assertPay(amount([bonusJob],[shift("Alvarado","2026-11-16",tags:[.init(tagKey:"bonus",label:"Bonus")])]),55_000)
    }
}
