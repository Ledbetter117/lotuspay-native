import Foundation
import XCTest
@testable import PayCore

final class BoundsTests: XCTestCase {
    func testVariedWeeksMatchIndependentIntegerOracleAfterRoundTrip() throws {
        for sample in 1...24 {
            let cents = 2000 + sample*117
            let j = job(rate:String(format:"%d.%02d",cents/100,cents%100))
            var shifts: [PayShift] = []
            var paid = 0, straight = 0
            for day in 0..<7 {
                let duration = 180 + (sample*73 + day*91) % 640
                let end = 360 + duration, unpaid = (sample + day) % 3 == 0 ? 30 : 0
                let minutes = duration - unpaid
                shifts.append(shift("s\(day)","2026-11-\(16+day)","06:00",String(format:"%02d:%02d",end/60,end%60),unpaid:unpaid))
                paid += minutes
                straight += (cents*minutes + 30)/60
            }
            let expected = straight + (cents*max(0,paid-2400) + 60)/120
            let restored = try JSONDecoder().decode([PayShift].self,from:JSONEncoder().encode(shifts))
            let report = amount([j],Array(restored.reversed()))
            assertPay(report,Int64(expected))
            XCTAssertEqual(report,amount([j],shifts))
        }
    }

    func testFiveThousandShiftReportAndImportCeiling() throws {
        let j = job(policy:"none")
        let first = try XCTUnwrap(PayCalendar.dayNumber("2000-01-01"))
        let shifts = (0..<5000).map { shift("day-\($0)",PayCalendar.ymd(first+$0),"07:00","15:00") }
        let from = shifts.first!.date, through = shifts.last!.date
        let start = Date()
        let report = amount([j],shifts,from,through)
        print("5,000 shifts, 2.4 million wall-clock minutes, full-range payroll: \(Date().timeIntervalSince(start)) seconds.")
        assertPay(report,160_000_000)
        XCTAssertTrue(report.overlapWarnings.isEmpty)
        XCTAssertFalse(amount([j],shifts + [shift("excess",through)], from,through).isComplete)
    }

    func testOverlapBoundariesZonesAndCap() {
        let night = shift("night","2026-11-15","19:00","07:00")
        let adjacent = shift("next","2026-11-16","07:00","15:00")
        var overlapping = shift("early","2026-11-16","06:30","15:00")
        func notes(_ shifts: [PayShift]) -> [String] {
            PayEngine.overlapWarnings(shifts:shifts,from:"2026-11-16",through:"2026-11-16")
        }
        XCTAssertEqual(notes([night,adjacent]),[])
        XCTAssertEqual(notes([night,overlapping]).count,1)
        overlapping.status = "cancelled"
        XCTAssertTrue(notes([night,overlapping]).isEmpty)
        var chicago = shift("IL","2026-11-16","07:00","08:00")
        var la = shift("CA","2026-11-16","05:30","06:30")
        chicago.timeZoneID = "America/Chicago"
        la.timeZoneID = "America/Los_Angeles"
        XCTAssertEqual(notes([chicago,la]).count,1)
        la.startTime = "07:00"; la.endTime = "08:00"
        XCTAssertTrue(notes([chicago,la]).isEmpty)
        XCTAssertTrue(notes([chicago,adjacent]).first?.contains("Possible wall-clock") == true)
        let dense = (0..<1000).map { shift("stack-\($0)","2026-11-16") }
        XCTAssertEqual(notes(dense).count,50)
        XCTAssertTrue(notes(dense).last?.contains("Additional overlaps") == true)
    }

    func testAlvaradoRoundsTheCombinedPayableTierOnce() {
        var j = job(rate:"0.32",policy:"california_daily")
        var flat = PayRule(id:"bonus",name:"Bonus",kind:"flat_shift")
        flat.flatAmount = "0.80"; flat.tagKey = "bonus"
        j.payRules = [flat]
        let s = shift("odd-cent","2026-11-16","07:00","15:01",tags:[.init(tagKey:"bonus",label:"Bonus")])
        // 1 minute of OT has a 32/120-cent hourly part and a (80 × 3)/(480 × 2)-cent flat-bonus part.
        assertPay(amount([j],[s]),338)
        assertPay(PayEngine.legacyEstimate(jobs:[j],shifts:[s],from:s.date,through:s.date),337)
        var attended = s
        attended.endTime = "07:30"; attended.unpaidBreakMinutes = 30
        assertPay(amount([j],[attended]),80) // A fixed per-shift award still pays once when hourly pay is zero.
    }

    func testOvertimePoolConflictsKeepStraightPayAndIgnoreOrderOrArchival() {
        var a = job("ICU",policy:"none"), b = job("Float")
        a.employerGroupId = "hospital"; b.employerGroupId = "hospital"
        let shifts = (16...20).map { shift("s\($0)","2026-11-\($0)",jobID:$0 < 19 ? a.id : b.id) }
        let conflicts = amount([a,b],shifts)
        XCTAssertEqual(conflicts.grossCents,200_000)
        XCTAssertTrue(conflicts.issues.first?.contains("hospital") == true)
        XCTAssertTrue(conflicts.issues.first?.contains("ICU") == true)
        XCTAssertEqual(amount([b,a],shifts),conflicts)
        a.archived = true
        XCTAssertEqual(amount([a,b],shifts),conflicts)
        a.archived = false; b.archived = true
        XCTAssertEqual(amount([b,a],shifts),conflicts)
        b.archived = false
        // The historical reconstruction retains v1's documented first-active job precedence.
        assertPay(PayEngine.legacyEstimate(jobs:[a,b],shifts:shifts,from:"2026-11-16",through:"2026-11-22"),200_000)
        assertPay(PayEngine.legacyEstimate(jobs:[b,a],shifts:shifts,from:"2026-11-16",through:"2026-11-22"),220_000)
        a.overtimePolicy = "flsa_40"
        b.payPeriodCadence = "monthly"; b.payPeriodAnchorDate = "2026-12-13"
        XCTAssertNil(PayEngine.poolConflict(jobs:[a,b],for:a))
        assertPay(amount([a,b],shifts),220_000)
        var edited = b
        edited.workweekStartDay = 0
        XCTAssertNotNil(PayEngine.poolConflict(jobs:[a,b],for:edited))
        edited.employerGroupId = "new employer"
        XCTAssertNil(PayEngine.poolConflict(jobs:[a,b],for:edited))
        a.overtimePolicy = "healthcare_8_80"; b.overtimePolicy = "healthcare_8_80"
        b.workweekStartDay = 0; b.payPeriodAnchorDate = "2026-11-02"
        XCTAssertNil(PayEngine.poolConflict(jobs:[a,b],for:b))
        b.payPeriodAnchorDate = "2026-11-09"
        XCTAssertNotNil(PayEngine.poolConflict(jobs:[a,b],for:b))
    }
}
