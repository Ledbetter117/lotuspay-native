import Foundation

public struct PayRate: Codable, Equatable, Sendable {
    public var effectiveDate: String
    public var baseRate: String
    public var note: String?

    public init(effectiveDate: String, baseRate: String, note: String? = nil) {
        self.effectiveDate = effectiveDate
        self.baseRate = baseRate
        self.note = note
    }
}

public struct PayRule: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var kind: String
    public var tagKey: String?
    public var ratePerHour: String?
    public var multiplier: String?
    public var flatAmount: String?
    public var daysOfWeek: [Int]?
    public var windowStartMin: Int?
    public var windowEndMin: Int?
    public var spanStartDay: Int?
    public var spanEndDay: Int?
    public var windowMode: String?
    public var holidayDates: [String]?
    public var stacking = "stack"
    public var exclusionGroup: String?
    public var includeInRegularRate = true
    public var effectiveDate: String?
    public var sourceNote: String?

    public init(id: String, name: String, kind: String) {
        self.id = id
        self.name = name
        self.kind = kind
    }
}

public struct PayJob: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var employer: String
    public var employerGroupId: String
    public var facility = ""
    public var role = ""
    public var employmentType = ""
    public var colorSwatchId = "petal-rose"
    public var colorHex = "#C82D75"
    public var state = "IA"
    public var rateHistory: [PayRate]
    public var payPeriodCadence = "weekly"
    public var payPeriodAnchorDate = "2026-01-05"
    public var paydayOffsetDays = 0
    public var workweekStartDay = 1
    public var overtimePolicy = "flsa_40"
    public var breakWindowPolicy = "non_window_first"
    public var payRules: [PayRule] = []
    public var archived: Bool?

    public init(id: String, name: String, employerGroupId: String, rateHistory: [PayRate]) {
        self.id = id
        self.name = name
        self.employer = name
        self.employerGroupId = employerGroupId
        self.rateHistory = rateHistory
    }
}

public struct PayTag: Codable, Equatable, Sendable {
    public var tagKey: String
    public var label: String
    public var minutes: Int?

    public init(tagKey: String, label: String, minutes: Int? = nil) {
        self.tagKey = tagKey
        self.label = label
        self.minutes = minutes
    }
}

public struct TimedBreak: Codable, Equatable, Sendable {
    public var offsetMinutes: Int
    public var minutes: Int

    public init(offsetMinutes: Int, minutes: Int) {
        self.offsetMinutes = offsetMinutes
        self.minutes = minutes
    }
}

public struct PayShift: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var jobId: String
    public var date: String
    public var startTime: String
    public var endTime: String
    public var unpaidBreakMinutes: Int
    public var tags: [PayTag]
    public var status: String
    public var dstAdjustmentMinutes: Int?
    public var notes: String?
    public var timedBreaks: [TimedBreak]?
    public var timeZoneID: String?
    public var startFold: Int?
    public var endFold: Int?

    public init(id: String, jobId: String, date: String, startTime: String, endTime: String,
                unpaidBreakMinutes: Int = 0, tags: [PayTag] = [], status: String = "worked",
                dstAdjustmentMinutes: Int? = nil, notes: String? = nil, timedBreaks: [TimedBreak]? = nil,
                timeZoneID: String? = nil, startFold: Int? = nil, endFold: Int? = nil) {
        self.id = id
        self.jobId = jobId
        self.date = date
        self.startTime = startTime
        self.endTime = endTime
        self.unpaidBreakMinutes = unpaidBreakMinutes
        self.tags = tags
        self.status = status
        self.dstAdjustmentMinutes = dstAdjustmentMinutes
        self.notes = notes
        self.timedBreaks = timedBreaks
        self.timeZoneID = timeZoneID
        self.startFold = startFold
        self.endFold = endFold
    }
}

public struct PayComponent: Equatable, Sendable {
    public var jobId: String
    public var shiftId: String
    public var date: String
    public var throughDate: String?
    public var label: String
    public var kind: String
    public var ruleId: String?
    public var minutes: Int
    public var cents: Int64
    public var rateCentsPerHour: Int64?
    public var minutesAreExact = true
    public var isGuaranteedMinimum = false
}

public struct PayEstimate: Equatable, Sendable {
    public let grossCents: Int64
    public let issues: [String]
    public let components: [PayComponent]
    public let perJobCents: [String: Int64]
    public var overlapWarnings: [String] = []
    public var isComplete: Bool { issues.isEmpty }
}

struct PayInputError: LocalizedError {
    let reason: String
    init(_ reason: String) { self.reason = reason }
    var errorDescription: String? { reason }
}
