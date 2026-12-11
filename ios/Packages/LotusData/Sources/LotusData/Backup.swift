import Foundation
import PayCore

struct WireLedger: Codable {
    let schemaVersion: Int
    let format: String?
    let revision: Int?
    let exportedAt: String?
    let theme: String
    let defaultState: String
    let isDemoData: Bool
    let netProfile: NetProfile
    let jobs: [PayJob]
    let shifts: [PayShift]
    let paychecks: [Paycheck]
    let historicalEstimates: [HistoricalEstimate]?
    let corrections: [PayCorrection]?

    init(_ ledger: Ledger, version: Int) {
        schemaVersion = version
        format = version == 2 ? "lotuspay-native" : nil
        revision = ledger.revision
        exportedAt = ledger.exportedAt
        theme = ledger.theme
        defaultState = ledger.defaultState
        isDemoData = ledger.isDemoData
        netProfile = ledger.netProfile
        jobs = ledger.jobs
        shifts = ledger.shifts
        paychecks = ledger.paychecks
        historicalEstimates = version == 2 ? ledger.historicalEstimates : nil
        corrections = version == 2 ? ledger.corrections : nil
    }

    var ledger: Ledger {
        var value = Ledger()
        value.revision = revision ?? 0
        value.exportedAt = exportedAt
        value.theme = theme
        value.defaultState = defaultState
        value.isDemoData = isDemoData
        value.netProfile = netProfile
        value.jobs = jobs
        value.shifts = shifts
        value.paychecks = paychecks
        value.historicalEstimates = historicalEstimates ?? []
        value.corrections = corrections ?? []
        return value
    }
}

public enum Backup {
    static let maxUnits = 5_000_000
    private static let maxBytes = 3 * maxUnits   // Maximum UTF-8 bytes per UTF-16 code unit.

    public static func read(from url: URL) throws -> Data {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var data = Data()
        while let chunk = try handle.read(upToCount: 65_536), !chunk.isEmpty {
            guard chunk.count <= maxBytes - data.count else { throw BackupError.tooLarge }
            data.append(chunk)
        }
        try checkSize(data)
        return data
    }

    static func checkSize(_ data: Data) throws {
        guard data.count <= maxBytes else { throw BackupError.tooLarge }
        guard let string = String(data: data, encoding: .utf8) else {
            throw BackupError.invalid("The backup must be UTF-8 JSON.")
        }
        guard string.utf16.count <= maxUnits else { throw BackupError.tooLarge }
    }

    public static func preview(_ data: Data) throws -> BackupPreview {
        try checkSize(data)
        var inspection = BackupStructure(data)
        try inspection.check()
        let wire: WireLedger
        do {
            wire = try JSONDecoder().decode(WireLedger.self, from: data)
        } catch {
            throw BackupError.invalid("A required field is missing or has an invalid type.")
        }
        var ledger = wire.ledger
        switch (wire.schemaVersion, wire.format) {
        case (1, nil):
            guard wire.corrections == nil, !ledger.shifts.contains(where: hasNativeTiming) else {
                throw BackupError.invalid("Version 1 cannot contain native timing or correction fields.")
            }
        case (2, "lotuspay-web"):
            guard wire.corrections == nil, wire.historicalEstimates == nil,
                  ledger.shifts.allSatisfy({ $0.timeZoneID == nil && $0.startFold == nil && $0.endFold == nil }) else {
                throw BackupError.invalid("The web backup contains fields outside its version-2 format.")
            }
        case (2, "lotuspay-native"), (2, nil):
            break
        default:
            throw BackupError.unsupportedVersion
        }
        try ledger.validate()
        var warnings: [String] = []
        if wire.schemaVersion == 1 {
            warnings = Migration.reconstruct(in: &ledger)
        }
        return BackupPreview(sourceVersion: wire.schemaVersion, ledger: ledger, warnings: warnings)
    }

    public static func decode(_ data: Data) throws -> Ledger {
        try preview(data).ledger
    }

    public static func encode(_ ledger: Ledger, version: Int = 2) throws -> Data {
        guard version == 1 || version == 2 else { throw BackupError.unsupportedVersion }
        try ledger.validate()
        if version == 1 && (!ledger.historicalEstimates.isEmpty || !ledger.corrections.isEmpty ||
                            ledger.shifts.contains(where: hasNativeTiming) || ledger.revision > 9_007_199_254_740_991) {
            throw BackupError.needsVersion2
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let data = try encoder.encode(WireLedger(ledger, version: version))
        try checkSize(data)
        return data
    }

    private static func hasNativeTiming(_ shift: PayShift) -> Bool {
        shift.timedBreaks != nil || shift.timeZoneID != nil || shift.startFold != nil || shift.endFold != nil
    }
}
