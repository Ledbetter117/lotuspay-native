import Foundation

/// Codable ignores unknown and repeated keys. Stop lossy imports and oversized collections before materializing models.
struct BackupStructure {
    private static let fields: [String: Set<String>] = [
        "root": ["schemaVersion", "format", "revision", "exportedAt", "theme", "defaultState", "isDemoData",
                 "jobs", "shifts", "paychecks", "netProfile", "historicalEstimates", "corrections"],
        "jobs": ["id", "name", "employer", "employerGroupId", "facility", "role", "employmentType", "colorSwatchId",
                 "colorHex", "state", "rateHistory", "payPeriodCadence", "payPeriodAnchorDate", "paydayOffsetDays",
                 "workweekStartDay", "overtimePolicy", "breakWindowPolicy", "payRules", "archived"],
        "rateHistory": ["effectiveDate", "baseRate", "note"],
        "payRules": ["id", "name", "kind", "tagKey", "ratePerHour", "multiplier", "flatAmount", "daysOfWeek",
                     "windowStartMin", "windowEndMin", "spanStartDay", "spanEndDay", "windowMode", "holidayDates",
                     "stacking", "exclusionGroup", "includeInRegularRate", "effectiveDate", "sourceNote"],
        "shifts": ["id", "jobId", "date", "startTime", "endTime", "unpaidBreakMinutes", "tags", "status",
                   "dstAdjustmentMinutes", "notes", "timedBreaks", "timeZoneID", "startFold", "endFold"],
        "timedBreaks": ["offsetMinutes", "minutes"],
        "tags": ["tagKey", "label", "minutes"],
        "paychecks": ["id", "jobId", "periodStart", "periodEnd", "payday", "amountType", "actualAmount", "notes", "createdAt"],
        "netProfile": ["enabled", "filingStatus", "federalWithholdingBps", "stateWithholdingBps", "includeFica", "perJobDeductions"],
        "deduction": ["preTaxRetirementBps", "preTaxFixedPerPeriod", "postTaxFixedPerPeriod"],
        "historicalEstimates": ["id", "employerGroupId", "periodStart", "periodEnd", "shiftIDs", "amountCents", "origin", "ruleVersion"],
        "corrections": ["id", "employerGroupId", "periodStart", "periodEnd", "shiftIDs", "oldCents", "newCents", "reason",
                        "origin", "oldRuleVersion", "newRuleVersion"]
    ]
    private static let arrayLimits = [
        "jobs": 50, "shifts": 5000, "paychecks": 1000, "rateHistory": 50, "payRules": 60, "daysOfWeek": 7,
        "holidayDates": 60, "tags": 20, "timedBreaks": 480, "historicalEstimates": 5000, "corrections": 5000, "shiftIDs": 5000
    ]
    private let bytes: [UInt8]
    private var index = 0
    private let malformed = BackupError.invalid("The backup contains malformed JSON.")

    init(_ data: Data) { bytes = Array(data) }

    mutating func check() throws {
        whitespace()
        guard index < bytes.count, bytes[index] == 123 else { throw malformed }
        try value("root", depth: 0)
        whitespace()
        guard index == bytes.count else { throw malformed }
    }

    private mutating func whitespace() {
        while index < bytes.count, [9, 10, 13, 32].contains(bytes[index]) { index += 1 }
    }

    private mutating func consume(_ byte: UInt8) -> Bool {
        whitespace()
        guard index < bytes.count, bytes[index] == byte else { return false }
        index += 1
        return true
    }

    /// The platform JSON decoder checks escape syntax, scalar syntax and required field types.
    private mutating func stringRange() throws -> Range<Int> {
        let start = index
        guard consume(34) else { throw malformed }
        while index < bytes.count {
            let byte = bytes[index]
            index += 1
            if byte == 34 { return start..<index }
            if byte == 92 {
                guard index < bytes.count else { throw malformed }
                index += 1
            }
        }
        throw malformed
    }

    private mutating func object(_ role: String, depth: Int) throws {
        let isMap = role == "perJobDeductions"
        guard isMap || Self.fields[role] != nil else { throw malformed }
        index += 1
        if consume(125) { return }
        var keys: Set<String> = []
        repeat {
            whitespace()
            let range = try stringRange()
            guard range.count <= 1_000 else { throw malformed }
            let inner = bytes[(range.lowerBound + 1)..<(range.upperBound - 1)]
            let key: String
            if inner.contains(92) {
                guard let decoded = try? JSONDecoder().decode(String.self, from: Data(bytes[range])) else { throw malformed }
                key = decoded
            } else {
                key = String(decoding: inner, as: UTF8.self)
            }
            guard keys.insert(key).inserted else { throw BackupError.invalid("The backup contains a duplicate JSON key.") }
            guard keys.count <= 50 else { throw BackupError.invalid("The backup contains too many fields or deductions.") }
            guard isMap || Self.fields[role]?.contains(key) == true else {
                throw BackupError.invalid("The backup contains an unsupported field. Its data cannot be preserved by this version.")
            }
            guard consume(58) else { throw malformed }
            try value(isMap ? "deduction" : key, depth: depth + 1)
        } while consume(44)
        guard consume(125) else { throw malformed }
    }

    private mutating func value(_ role: String, depth: Int) throws {
        whitespace()
        guard depth <= 12, index < bytes.count else { throw malformed }
        switch bytes[index] {
        case 123:
            try object(role, depth: depth)
        case 91:
            guard let limit = Self.arrayLimits[role] else { throw malformed }
            index += 1
            if consume(93) { return }
            var count = 0
            repeat {
                count += 1
                guard count <= limit else { throw BackupError.invalid("The \(role) collection exceeds its allowed count.") }
                try value(role, depth: depth + 1)
            } while consume(44)
            guard consume(93) else { throw malformed }
        case 34:
            _ = try stringRange()
        case 45, 48...57, 102, 110, 116:
            let start = index
            while index < bytes.count, ![9, 10, 13, 32, 44, 93, 125].contains(bytes[index]) { index += 1 }
            guard index - start <= 64 else { throw malformed }
        default:
            throw malformed
        }
    }
}
