import Foundation
import PayCore

public struct Paycheck: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var jobId: String
    public var periodStart: String
    public var periodEnd: String
    public var payday: String
    public var amountType: String
    public var actualAmount: String
    public var notes: String?
    public var createdAt: String

    public init(id: String, jobId: String, periodStart: String, periodEnd: String,
                payday: String, amountType: String, actualAmount: String, notes: String? = nil,
                createdAt: String = ISO8601DateFormatter().string(from: Date())) {
        self.id = id
        self.jobId = jobId
        self.periodStart = periodStart
        self.periodEnd = periodEnd
        self.payday = payday
        self.amountType = amountType
        self.actualAmount = actualAmount
        self.notes = notes
        self.createdAt = createdAt
    }
}

public struct JobDeductions: Codable, Equatable, Sendable {
    public var preTaxRetirementBps: Int
    public var preTaxFixedPerPeriod: String
    public var postTaxFixedPerPeriod: String

    public init(preTaxRetirementBps: Int = 0, preTaxFixedPerPeriod: String = "0.00",
                postTaxFixedPerPeriod: String = "0.00") {
        self.preTaxRetirementBps = preTaxRetirementBps
        self.preTaxFixedPerPeriod = preTaxFixedPerPeriod
        self.postTaxFixedPerPeriod = postTaxFixedPerPeriod
    }
}

public struct NetProfile: Codable, Equatable, Sendable {
    public var enabled: Bool
    public var filingStatus: String
    public var federalWithholdingBps: Int
    public var stateWithholdingBps: Int
    public var includeFica: Bool
    public var perJobDeductions: [String: JobDeductions]

    public init(enabled: Bool = false, filingStatus: String = "single",
                federalWithholdingBps: Int = 1200, stateWithholdingBps: Int = 380,
                includeFica: Bool = true, perJobDeductions: [String: JobDeductions] = [:]) {
        self.enabled = enabled
        self.filingStatus = filingStatus
        self.federalWithholdingBps = federalWithholdingBps
        self.stateWithholdingBps = stateWithholdingBps
        self.includeFica = includeFica
        self.perJobDeductions = perJobDeductions
    }
}

/// An estimate supplied by an earlier writer. Its recorded value and attribution travel together.
public struct HistoricalEstimate: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var employerGroupId: String
    public var periodStart: String
    public var periodEnd: String
    public var shiftIDs: [String]
    public var amountCents: Int64
    public var origin: String
    public var ruleVersion: String

    public init(id: String, employerGroupId: String, periodStart: String, periodEnd: String,
                shiftIDs: [String], amountCents: Int64, origin: String, ruleVersion: String) {
        self.id = id
        self.employerGroupId = employerGroupId
        self.periodStart = periodStart
        self.periodEnd = periodEnd
        self.shiftIDs = shiftIDs
        self.amountCents = amountCents
        self.origin = origin
        self.ruleVersion = ruleVersion
    }
}

/// Amounts refer to the identified period as it was imported, independent of subsequently edited shifts.
public struct PayCorrection: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var employerGroupId: String
    public var periodStart: String
    public var periodEnd: String
    public var shiftIDs: [String]
    public var oldCents: Int64
    public var newCents: Int64
    public var reason: String
    public var origin: String
    public var oldRuleVersion: String
    public var newRuleVersion: String
}

public struct Ledger: Equatable, Sendable {
    public var revision: Int = 0
    public var exportedAt: String?
    public var theme = "lotus-dawn"
    public var defaultState = "IA"
    public var isDemoData = false
    public var jobs: [PayJob] = []
    public var shifts: [PayShift] = []
    public var paychecks: [Paycheck] = []
    public var netProfile = NetProfile()
    public var historicalEstimates: [HistoricalEstimate] = []
    public var corrections: [PayCorrection] = []

    public init() {}
}

public struct BackupPreview: Sendable {
    public let sourceVersion: Int
    public let ledger: Ledger
    public let warnings: [String]
}

public enum BackupError: LocalizedError, Equatable, Sendable {
    case invalid(String)
    case tooLarge
    case unsupportedVersion
    case needsVersion2
    case noPreviousImport
    case damagedStore
    case storeChanged
    case storageFull
    case locked
    case storageUnavailable

    public var errorDescription: String? {
        switch self {
        case .invalid(let message): return message
        case .tooLarge: return "The backup exceeds the 5,000,000 UTF-16 code-unit limit."
        case .unsupportedVersion: return "This backup version or format is unsupported."
        case .needsVersion2: return "This ledger contains timing or historical records that require a full version-2 backup."
        case .noPreviousImport: return "There is no previous import to undo."
        case .damagedStore: return "Saved data could not be verified. Keep the original store and retry after unlocking the device."
        case .storeChanged: return "The saved ledger changed. Reload it before trying again."
        case .storageFull: return "Storage is full. Free space and try again. Your last saved ledger is still on the device."
        case .locked: return "Unlock the device and reopen the ledger."
        case .storageUnavailable: return "Local storage is unavailable. Reopen the ledger before making another change."
        }
    }
}
