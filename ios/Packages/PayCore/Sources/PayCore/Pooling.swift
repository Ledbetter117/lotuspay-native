import Foundation

extension PayEngine {
    /// The candidate replaces its stored copy, including when an editor moves it to another employer group.
    public static func poolConflict(jobs: [PayJob], for job: PayJob) -> String? {
        let group = (jobs.filter { $0.id != job.id && $0.employerGroupId == job.employerGroupId } + [job]).sorted { $0.id < $1.id }
        var policies = Set<String>()
        for member in group {
            let alignment: Int
            switch member.overtimePolicy {
            case "none": alignment = 0
            case "flsa_40", "california_daily":
                guard (0...6).contains(member.workweekStartDay) else {
                    return "Employer group \(job.employerGroupId): Set a valid workweek start for \(member.name)."
                }
                alignment = member.workweekStartDay
            case "healthcare_8_80":
                guard let day = PayCalendar.dayNumber(member.payPeriodAnchorDate) else {
                    return "Employer group \(job.employerGroupId): Set a valid 14-day overtime anchor for \(member.name)."
                }
                alignment = positiveMod(day,14)
            default:
                return "Employer group \(job.employerGroupId): Overtime policy needed for \(member.name)."
            }
            policies.insert("\(member.overtimePolicy)/\(alignment)")
        }
        guard policies.count > 1 else { return nil }
        let roles = group.map { "\($0.name) (\($0.id))" }.joined(separator:", ")
        return "Employer group \(job.employerGroupId) has conflicting overtime settings for \(roles). Confirm a common policy and work-period start."
    }
}
