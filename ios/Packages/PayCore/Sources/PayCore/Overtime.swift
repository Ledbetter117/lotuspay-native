import Foundation

private func above(_ start: Int, _ end: Int, threshold: Int) -> Int {
    max(0, end - max(start, threshold))
}

func addOvertime(to entries: [DayPay], policy: Policy, legacy: Bool) -> [DayPay] {
    let buckets = Dictionary(grouping: entries) { policy.period($0.day) }
    var result: [DayPay] = []
    for key in buckets.keys.sorted() {
        var rows = buckets[key]!.sorted {
            if $0.day != $1.day { return $0.day < $1.day }
            if $0.start != $1.start { return $0.start < $1.start }
            return $0.shift < $1.shift
        }
        let total = rows.reduce(0) { $0 + $1.minutes }
        guard policy.kind != "none", total > 0 else { result += rows; continue }
        var days: [Int:Int] = [:]
        for row in rows where row.minutes > 0 { days[row.day, default: 0] += row.minutes }
        let seventh = policy.kind == "california_daily" && days.count == 7 && !(total <= 1800 && (days.values.max() ?? 0) <= 360)
        var dayCumulative: [Int:Int] = [:]
        var straight = 0
        var extra = [(half: Int, full: Int)]()
        for row in rows {
            let start = dayCumulative[row.day, default: 0], end = start + row.minutes
            dayCumulative[row.day] = end
            var half = 0, full = 0, regular = row.minutes
            if policy.kind == "healthcare_8_80" {
                half = above(start, end, threshold: 480)
                regular -= half
            } else if policy.kind == "california_daily" {
                if seventh && row.day == key + 6 {
                    full = above(start, end, threshold: 480)
                    half = row.minutes - full
                    regular = 0
                } else {
                    full = above(start, end, threshold: 720)
                    half = above(start, end, threshold: 480) - full
                    regular -= half + full
                }
            }
            let threshold = policy.kind == "healthcare_8_80" ? 4800 : 2400
            half += above(straight, straight + regular, threshold: threshold)
            straight += regular
            extra.append((half, full))
        }
        let half = extra.reduce(0) { $0 + $1.half }
        let full = extra.reduce(0) { $0 + $1.full }
        guard half + full > 0 else { result += rows; continue }
        let regularMinutes = total - half - full
        let flats = rows.reduce(Decimal(0)) { $0 + $1.flatUnits }
        let hourly = rows.reduce(Decimal(0)) { $0 + $1.hourlyUnits }
        let separateFlat = policy.kind == "california_daily" && flats > 0 && regularMinutes > 0
        let wage = hourly + (separateFlat ? 0 : flats)
        let displayed = try? Exact.int64(Exact.rounded((hourly + flats) * 60, Exact.scale * Decimal(total)))
        let policyName = policy.kind == "healthcare_8_80" ? "8-and-80" : (policy.kind == "california_daily" ? "California" : "Weekly")
        for double in [false, true] {
            var count = 0, previous = Decimal(0)
            for i in rows.indices {
                let minutes = double ? extra[i].full : extra[i].half
                guard minutes > 0 else { continue }
                count += minutes
                let a = wage * Decimal(count), b = Exact.scale * Decimal(total) * (double ? 1 : 2)
                var paid = Exact.rounded(a, b)
                if separateFlat {
                    let c = flats * Decimal(count) * (double ? 2 : 3), d = Exact.scale * Decimal(regularMinutes) * (double ? 1 : 2)
                    paid = legacy ? paid + Exact.rounded(c, d) : Exact.roundedSum(a,b,c,d)
                }
                rows[i].lines.append(Line(kind: double ? "doubletime" : "overtime", rule: nil,
                    label: policyName + (double ? " double-time premium" : " overtime premium"), minutes: minutes,
                    rate: displayed, cents: paid - previous))
                previous = paid
            }
        }
        result += rows
    }
    return result
}
