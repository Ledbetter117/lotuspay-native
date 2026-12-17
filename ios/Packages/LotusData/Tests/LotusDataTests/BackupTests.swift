import Foundation
import PayCore
import XCTest
@testable import LotusData

func legacyFixture() throws -> Data {
    let url = try XCTUnwrap(Bundle.module.url(forResource: "legacy-workweek", withExtension: "json", subdirectory: "Fixtures"))
    return try Backup.read(from: url)
}

private func json(_ data: Data) throws -> Fields {
    try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? Fields)
}

private func mutate(_ original: Data, _ change: (inout Fields) -> Void) throws -> Data {
    var object = try json(original)
    change(&object)
    return try JSONSerialization.data(withJSONObject: object)
}

final class BackupTests: XCTestCase {
    func testOriginalWorkweekCorrectionAndIndependentPaycheckSurviveSecondInstall() throws {
        let source = try legacyFixture()
        let preview = try Backup.preview(source)
        let value = preview.ledger
        XCTAssertEqual(preview.sourceVersion, 1)
        XCTAssertTrue(preview.warnings.isEmpty)
        XCTAssertEqual(value.jobs.map(\.id), ["legacy-job-A"])
        XCTAssertEqual(value.shifts.count, 5)
        XCTAssertEqual(value.shifts.last?.id, "legacy-overnight")
        XCTAssertEqual(value.shifts.last?.notes, "One editable overnight entry ☾")
        let correction = try XCTUnwrap(value.corrections.first)
        XCTAssertEqual(value.corrections.count, 1)
        XCTAssertEqual(correction.periodStart, "2026-11-16")
        XCTAssertEqual(correction.periodEnd, "2026-11-29")
        XCTAssertEqual(Set(correction.shiftIDs), Set(value.shifts.map(\.id)))
        XCTAssertEqual(correction.oldCents, 52 * 4000 + 12 * 2000)
        XCTAssertEqual(correction.newCents, 52 * 4000 + 4 * 2000)
        XCTAssertEqual(correction.origin, "reconstructed")
        XCTAssertTrue(correction.oldRuleVersion.contains("19df709"))
        XCTAssertNotEqual(correction.oldRuleVersion, correction.newRuleVersion)
        XCTAssertEqual(value.paychecks.first?.actualAmount, "2100.00")
        XCTAssertEqual(value.netProfile.perJobDeductions["legacy-job-A"]?.preTaxFixedPerPeriod, "0002.50")
        let full = try Backup.encode(value)
        XCTAssertEqual(try Backup.preview(full).sourceVersion, 2)
        XCTAssertEqual(try Backup.decode(full), value)
        XCTAssertEqual(try Backup.encode(Backup.decode(full)), full)
        XCTAssertEqual(try Backup.preview(source).ledger, value)
        XCTAssertThrowsError(try Backup.encode(value, version: 1)) { XCTAssertEqual($0 as? BackupError, .needsVersion2) }

        let changedStub = try mutate(source) { root in
            var checks = root["paychecks"] as! [Fields]
            checks[0]["actualAmount"] = "-3.25"
            root["paychecks"] = checks
        }
        let revised = try Backup.decode(changedStub)
        XCTAssertEqual(revised.corrections, value.corrections)
        XCTAssertEqual(revised.paychecks[0].actualAmount, "-3.25")
    }

    func testLegacyRoundTripPreservesAllRepresentableFieldsAndHistoricalOrigin() throws {
        var original = try Backup.decode(legacyFixture())
        original.shifts.removeLast()
        original.corrections.removeAll()
        var rule = PayRule(id: "r", name: "Legacy premium", kind: "time_window")
        rule.tagKey = "charge"
        rule.ratePerHour = "+0004.20"
        rule.multiplier = "1.1250"
        rule.flatAmount = "12.00"
        rule.daysOfWeek = [5, 6, 0]
        rule.windowStartMin = 1185
        rule.windowEndMin = 455
        rule.spanStartDay = 5
        rule.spanEndDay = 1
        rule.windowMode = "exact_overlap"
        rule.holidayDates = ["2028-02-29"]
        rule.stacking = "replace_lower_in_group"
        rule.exclusionGroup = "night"
        rule.includeInRegularRate = false
        rule.effectiveDate = "2026-08-01"
        rule.sourceNote = "Signed schedule"
        original.jobs[0].payRules = [rule]
        original.jobs[0].archived = true
        original.shifts[0].dstAdjustmentMinutes = 60
        original.shifts[1].tags = [.init(tagKey: "charge", label: "Charge ☀", minutes: 45)]
        original.shifts[2].status = "scheduled"
        original.shifts[3].status = "cancelled"
        original.jobs[0].rateHistory.append(.init(effectiveDate: "2027-01-01", baseRate: "40.05", note: "future"))
        original.paychecks[0].amountType = "net"
        original.paychecks[0].actualAmount = "-0003.85"
        original.isDemoData = true
        let v1 = try Backup.encode(original, version: 1)
        let serialized = try json(v1)
        XCTAssertNil(serialized["corrections"])
        XCTAssertNil(serialized["format"])
        XCTAssertEqual(try Backup.decode(v1), original)
        XCTAssertEqual(try LedgerRows.join(LedgerRows.split(original)), original)

        let historical = HistoricalEstimate(id: "printed-estimate", employerGroupId: "employer A", periodStart: "2026-11-16",
                                           periodEnd: "2026-11-29", shiftIDs: ["shift-16"], amountCents: 231999,
                                           origin: "Saved estimate", ruleVersion: "Payroll worksheet 4")
        let oldField = try JSONSerialization.jsonObject(with: JSONEncoder().encode(historical))
        let extended = try mutate(legacyFixture()) { $0["historicalEstimates"] = [oldField] }
        let migrated = try Backup.decode(extended)
        XCTAssertEqual(migrated.historicalEstimates, [historical])
        XCTAssertEqual(migrated.corrections.first?.oldCents, 232000)
        XCTAssertEqual(try Backup.decode(Backup.encode(migrated)), migrated)
    }

    func testNativeTimingAndMarkedWebTimingCannotLeakIntoV1() throws {
        var ledger = try Backup.decode(legacyFixture())
        ledger.corrections = []
        ledger.shifts[4].unpaidBreakMinutes = 30
        ledger.shifts[4].timedBreaks = [.init(offsetMinutes: 180, minutes: 30)]
        let native = try Backup.encode(ledger)
        XCTAssertEqual(try Backup.decode(native), ledger)
        XCTAssertThrowsError(try Backup.encode(ledger, version: 1))
        let web = try mutate(native) {
            $0["format"] = "lotuspay-web"
            $0.removeValue(forKey: "historicalEstimates")
            $0.removeValue(forKey: "corrections")
        }
        XCTAssertEqual(try Backup.preview(web).ledger, ledger)
        XCTAssertEqual(try Backup.preview(web).sourceVersion, 2)
        XCTAssertThrowsError(try Backup.decode(mutate(web) { $0["schemaVersion"] = 1; $0.removeValue(forKey: "format") }))
        XCTAssertThrowsError(try Backup.decode(mutate(native) { $0["format"] = "lotuspay-web" }))
        ledger.shifts[0].timedBreaks = []
        ledger.shifts[4].timeZoneID = "America/Chicago"
        XCTAssertEqual(try LedgerRows.join(LedgerRows.split(ledger)), ledger)
        ledger.shifts[4].timedBreaks = [.init(offsetMinutes: 715, minutes: 30)]
        XCTAssertThrowsError(try Backup.encode(ledger))
    }

    func testIncompleteWorkweekRetainsUntimedBreakWithoutInventingHistory() throws {
        let source = try mutate(legacyFixture()) { root in
            var shifts = root["shifts"] as! [Fields]
            shifts[4]["unpaidBreakMinutes"] = 30
            root["shifts"] = shifts
        }
        let preview = try Backup.preview(source)
        XCTAssertNil(preview.ledger.shifts[4].timedBreaks)
        XCTAssertEqual(preview.ledger.shifts[4].unpaidBreakMinutes, 30)
        XCTAssertEqual(preview.ledger.paychecks[0].actualAmount, "2100.00")
        XCTAssertTrue(preview.ledger.corrections.isEmpty)
        XCTAssertFalse(preview.warnings.isEmpty)
    }

    func testOverlongBreakIsRejectedBySchemaAndFlaggedByPayEngine() throws {
        let source = try mutate(legacyFixture()) { root in
            var shifts = root["shifts"] as! [Fields]
            shifts[0]["startTime"] = "08:00"
            shifts[0]["endTime"] = "09:00"
            shifts[0]["unpaidBreakMinutes"] = 90
            root["shifts"] = shifts
        }
        XCTAssertThrowsError(try Backup.decode(source))
        var ledger = try Backup.decode(legacyFixture())
        ledger.shifts[0].startTime = "08:00"
        ledger.shifts[0].endTime = "09:00"
        ledger.shifts[0].unpaidBreakMinutes = 90
        XCTAssertThrowsError(try Backup.encode(ledger))
        let shift = ledger.shifts[0]
        XCTAssertThrowsError(try PayEngine.validateBreaks(shift))
        let pay = PayEngine.estimate(jobs: ledger.jobs, shifts: [shift], from: shift.date, through: shift.date)
        XCTAssertFalse(pay.isComplete)
        var richer = ledger
        richer.shifts[0].timeZoneID = "America/Chicago"
        XCTAssertThrowsError(try Backup.encode(richer))
    }

    func testMalformedAndLossyInputsFailBeforeReplacingALedger() throws {
        let source = try legacyFixture()
        let bad: [(inout Fields) -> Void] = [
            { $0["schemaVersion"] = 3 },
            { $0["revision"] = -1 },
            { $0["unrecognizedEstimate"] = 232000 },
            { $0.removeValue(forKey: "paychecks") },
            { $0["jobs"] = Array(repeating: ($0["jobs"] as! [Fields])[0], count: 51) },
            { $0["shifts"] = Array(repeating: ($0["shifts"] as! [Fields])[0], count: 5001) },
            { $0["paychecks"] = Array(repeating: ($0["paychecks"] as! [Fields])[0], count: 1001) },
            { var j = $0["jobs"] as! [Fields]; j.append(j[0]); $0["jobs"] = j },
            { var s = $0["shifts"] as! [Fields]; s[1]["id"] = s[0]["id"]; $0["shifts"] = s },
            { var p = $0["paychecks"] as! [Fields]; p.append(p[0]); $0["paychecks"] = p },
            { var j = $0["jobs"] as! [Fields]; j[0]["id"] = "__proto__"; $0["jobs"] = j },
            { var j = $0["jobs"] as! [Fields]; j[0]["rateHistory"] = [ ["effectiveDate":"2026-01-01", "baseRate":"1e4"] ]; $0["jobs"] = j },
            { var j = $0["jobs"] as! [Fields]; let rates = j[0]["rateHistory"] as! [Fields]; j[0]["rateHistory"] = rates + rates; $0["jobs"] = j },
            { var s = $0["shifts"] as! [Fields]; s[0]["jobId"] = "gone"; $0["shifts"] = s },
            { var s = $0["shifts"] as! [Fields]; s[0]["date"] = "2026-02-29"; $0["shifts"] = s },
            { var s = $0["shifts"] as! [Fields]; s[0]["endTime"] = "24:01"; $0["shifts"] = s },
            { var s = $0["shifts"] as! [Fields]; s[0]["notes"] = String(repeating: "🌸", count: 151); $0["shifts"] = s },
            { var p = $0["paychecks"] as! [Fields]; p[0]["periodEnd"] = "2026-01-01"; $0["paychecks"] = p },
            { var p = $0["paychecks"] as! [Fields]; p[0]["jobId"] = "gone"; $0["paychecks"] = p },
            { var p = $0["paychecks"] as! [Fields]; p[0]["actualAmount"] = "-1000000000.00"; $0["paychecks"] = p },
            { var n = $0["netProfile"] as! Fields; let d = n["perJobDeductions"] as! [String:Fields]; n["perJobDeductions"] = ["gone":d["legacy-job-A"]!]; $0["netProfile"] = n }
        ]
        for (i, change) in bad.enumerated() {
            XCTAssertThrowsError(try Backup.decode(mutate(source, change)), "Mutation \(i) was accepted")
        }
        let duplicate = #"{"theme":"lotus-dawn","th\u0065me":"jade-pond"}"#
        XCTAssertThrowsError(try Backup.decode(Data(duplicate.utf8))) {
            XCTAssertEqual($0 as? BackupError, .invalid("The backup contains a duplicate JSON key."))
        }
        XCTAssertThrowsError(try Backup.decode(Data([0xFF])))
        XCTAssertThrowsError(try Backup.decode(Data("[[[[[[[[[[[[[[[[]]]]]]]]]]]]]]]]".utf8)))
    }

    func testExactUTF16CeilingAndBoundedURLRead() throws {
        let blank = try json(Backup.encode(Ledger()))
        var base = blank
        base["exportedAt"] = ""
        let overhead = try JSONSerialization.data(withJSONObject: base, options: [.sortedKeys]).count
        let extra = Backup.maxUnits - overhead
        base["exportedAt"] = String(repeating: "界", count: extra)
        let allowed = try JSONSerialization.data(withJSONObject: base, options: [.sortedKeys])
        XCTAssertGreaterThan(allowed.count, Backup.maxUnits)
        XCTAssertEqual(try Backup.decode(allowed).exportedAt?.utf16.count, extra)
        base["exportedAt"] = String(repeating: "界", count: extra) + "x"
        let excessive = try JSONSerialization.data(withJSONObject: base)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: url) }
        try excessive.write(to: url)
        XCTAssertThrowsError(try Backup.read(from: url)) { XCTAssertEqual($0 as? BackupError, .tooLarge) }
        XCTAssertThrowsError(try Backup.decode(excessive)) { XCTAssertEqual($0 as? BackupError, .tooLarge) }
    }

    func testRowProjectionDetectsOrphansAndLostOrder() throws {
        let ledger = try Backup.decode(legacyFixture())
        let rows = try LedgerRows.split(ledger)
        XCTAssertTrue(Set(rows.map(\.id.table)).isSuperset(of: ["LedgerSettings", "Job", "Shift", "Rate", "Paycheck", "Deduction", "Correction"]))
        XCTAssertEqual(try LedgerRows.join(rows.reversed()), ledger)
        XCTAssertThrowsError(try LedgerRows.join(rows + [rows[0]]))
        let orphaned = rows.filter { $0.id.table != "Job" }
        XCTAssertThrowsError(try LedgerRows.join(orphaned))
        let gap = rows.filter { $0.id.table != "Shift" || $0.position != 1 }
        XCTAssertThrowsError(try LedgerRows.join(gap))
    }

    func testSharedConformanceWireVectors() throws {
        let vectorsURL = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("conformance")
            .appendingPathComponent("vectors.json")
        let root = try json(Data(contentsOf: vectorsURL))
        let wireVectors = try XCTUnwrap(root["wireVectors"] as? [Fields])
        XCTAssertGreaterThanOrEqual(wireVectors.count, 7)

        for vec in wireVectors {
            let id = try XCTUnwrap(vec["id"] as? String)
            let expectSwiftValid = try XCTUnwrap(vec["expectSwiftValid"] as? Bool)
            let payloadObj = try XCTUnwrap(vec["payload"])
            let data = try JSONSerialization.data(withJSONObject: payloadObj)
            if expectSwiftValid {
                let decoded = try Backup.decode(data)
                _ = try Backup.encode(decoded, version: 2)
                if let expectV1 = vec["expectSwiftV1ExportValid"] as? Bool {
                    if expectV1 {
                        let v1 = try Backup.encode(decoded, version: 1)
                        let v1Obj = try json(v1)
                        XCTAssertEqual(v1Obj["schemaVersion"] as? Int, 1, id)
                        let reparsed = try Backup.decode(v1)
                        XCTAssertEqual(reparsed.shifts.count, decoded.shifts.count, id)
                    } else {
                        XCTAssertThrowsError(try Backup.encode(decoded, version: 1), id) {
                            XCTAssertEqual($0 as? BackupError, .needsVersion2, id)
                        }
                    }
                }
            } else {
                XCTAssertThrowsError(try Backup.decode(data), "Expected Swift rejection for \(id)")
            }
        }
    }

    func testMigrationReconstructsCaliforniaAndHealthcare880AndBoundary2200() throws {
        for policy in ["california_daily", "healthcare_8_80"] {
            let source = try mutate(legacyFixture()) { root in
                var jobs = root["jobs"] as! [Fields]
                jobs[0]["overtimePolicy"] = policy
                jobs[0]["payPeriodAnchorDate"] = "2026-11-16"
                root["jobs"] = jobs
                root["shifts"] = [[
                    "id": "ov-daily",
                    "jobId": "legacy-job-A",
                    "date": "2026-11-18",
                    "startTime": "19:00",
                    "endTime": "07:00",
                    "unpaidBreakMinutes": 0,
                    "tags": [],
                    "status": "worked"
                ]]
            }
            let preview = try Backup.preview(source)
            XCTAssertTrue(preview.warnings.isEmpty, policy)
            XCTAssertEqual(preview.ledger.corrections.count, 1, policy)
            XCTAssertEqual(preview.ledger.corrections.first?.oldCents, 56_000, policy)
            XCTAssertEqual(preview.ledger.corrections.first?.newCents, 48_000, policy)
            _ = try Backup.encode(preview.ledger, version: 2)
        }

        // LP-22: 2200-12-31 zero-OT overnight crossing must NOT fabricate a bogus -$280 correction.
        let boundary = try mutate(legacyFixture()) { root in
            var jobs = root["jobs"] as! [Fields]
            jobs[0]["overtimePolicy"] = "flsa_40"
            jobs[0]["workweekStartDay"] = 5 // 2200-12-31 is Wed -> Fri; test exact week boundary on Thu->Fri or Wed->Thu
            // 2200-12-31 is Wednesday (dow=3), so 2201-01-01 is Thursday (dow=4)
            jobs[0]["workweekStartDay"] = 4
            root["jobs"] = jobs
            root["shifts"] = [[
                "id": "s-2200",
                "jobId": "legacy-job-A",
                "date": "2200-12-31",
                "startTime": "19:00",
                "endTime": "07:00",
                "unpaidBreakMinutes": 0,
                "tags": [],
                "status": "worked"
            ]]
        }
        let boundaryPreview = try Backup.preview(boundary)
        XCTAssertTrue(boundaryPreview.warnings.isEmpty)
        XCTAssertTrue(boundaryPreview.ledger.corrections.isEmpty)
        _ = try Backup.encode(boundaryPreview.ledger, version: 1)
    }

    func testExplicitJsonNullOptionalFieldsAccepted() throws {
        let withNulls = try mutate(legacyFixture()) { root in
            root["exportedAt"] = NSNull()
            root["format"] = NSNull()
            var shifts = root["shifts"] as! [Fields]
            shifts[0]["notes"] = NSNull()
            root["shifts"] = shifts
        }
        let decoded = try Backup.decode(withNulls)
        XCTAssertNil(decoded.exportedAt)
        XCTAssertNil(decoded.shifts[0].notes)
    }

    func testUnambiguousTimeZoneExportsV1AndWebV2() throws {
        var ledger = try Backup.decode(legacyFixture())
        ledger.shifts.removeLast()
        ledger.corrections = []
        ledger.shifts[0].timeZoneID = "America/Chicago"

        // Plain non-DST shift with default timeZoneID exports cleanly to v1 and encodeWeb.
        let v1 = try Backup.encode(ledger, version: 1)
        let v1Decoded = try Backup.decode(v1)
        XCTAssertNil(v1Decoded.shifts[0].timeZoneID)

        // Adding timedBreaks exports cleanly via encodeWeb as v2 lotuspay-web.
        ledger.shifts[0].unpaidBreakMinutes = 30
        ledger.shifts[0].timedBreaks = [.init(offsetMinutes: 180, minutes: 30)]
        let webV2 = try Backup.encodeWeb(ledger)
        let webObj = try json(webV2)
        XCTAssertEqual(webObj["schemaVersion"] as? Int, 2)
        XCTAssertEqual(webObj["format"] as? String, "lotuspay-web")
        XCTAssertNil(webObj["corrections"])
        XCTAssertNil(webObj["historicalEstimates"])
        let webDecoded = try Backup.decode(webV2)
        XCTAssertNil(webDecoded.shifts[0].timeZoneID)
        XCTAssertEqual(webDecoded.shifts[0].timedBreaks, [.init(offsetMinutes: 180, minutes: 30)])

        // A true DST spring-forward zoned shift still requires version 2.
        ledger.shifts[0].date = "2026-03-07"
        ledger.shifts[0].startTime = "19:00"
        ledger.shifts[0].endTime = "07:00"
        ledger.shifts[0].unpaidBreakMinutes = 0
        ledger.shifts[0].timedBreaks = nil
        XCTAssertThrowsError(try Backup.encode(ledger, version: 1)) {
            XCTAssertEqual($0 as? BackupError, .needsVersion2)
        }
    }

    func testPortableRecoverySnapshotsBoundingAndPreservation() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("LotusPayAutoSnap-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let base = try Backup.decode(legacyFixture())
        let preURL = dir.appendingPathComponent(RecoverySnapshots.makePreImportName())
        try Backup.encode(base).write(to: preURL, options: .atomic)

        for step in 1...5 {
            var next = base
            next.revision = step
            let staged = try RecoverySnapshots.stageAutoSave(next, in: dir) { data, url in
                try data.write(to: url, options: .atomic)
            }
            let ts = Date(timeIntervalSince1970: 1_700_000_000 + Double(step * 60))
            try FileManager.default.setAttributes([.modificationDate: ts], ofItemAtPath: staged.path)
            RecoverySnapshots.pruneAutoSaves(in: dir)
        }

        let listed = try RecoverySnapshots.list(in: dir)
        let autos = listed.filter { RecoverySnapshots.isAutoSave($0.lastPathComponent) }
        let pre = listed.filter { RecoverySnapshots.isPreImport($0.lastPathComponent) }
        XCTAssertEqual(autos.count, RecoverySnapshots.maxAutoSnapshots)
        XCTAssertEqual(pre.count, 1)
        XCTAssertEqual(try Backup.decode(Backup.read(from: autos[0])).revision, 5)
        XCTAssertEqual(try Backup.decode(Backup.read(from: autos[2])).revision, 3)
        XCTAssertEqual(try Backup.decode(Backup.read(from: pre[0])), base)
    }
}
