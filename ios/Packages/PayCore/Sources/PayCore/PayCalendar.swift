import Foundation

struct CivilMinute {
    var day: Int
    var clock: Int
    var weekday: Int { positiveMod(day + 4, 7) }
}

func positiveMod(_ n: Int, _ divisor: Int) -> Int { (n % divisor + divisor) % divisor }

public enum PayCalendar {
    static let utc: Calendar = {
        var result = Calendar(identifier: .gregorian)
        result.timeZone = TimeZone(secondsFromGMT: 0)!
        return result
    }()

    public static func isPayrollDate(_ text: String) -> Bool { dayNumber(text) != nil }

    public static func dayNumber(_ text: String) -> Int? {
        parseDayNumber(text, years: 1900...2200)
    }

    public static func marginDayNumber(_ text: String) -> Int? {
        parseDayNumber(text, years: 1898...2202)
    }

    private static func parseDayNumber(_ text: String, years: ClosedRange<Int>) -> Int? {
        let bytes = Array(text.utf8)
        guard bytes.count == 10, bytes[4] == 45, bytes[7] == 45 else { return nil }
        func value(_ range: Range<Int>) -> Int? {
            let digits = bytes[range]
            guard digits.allSatisfy({ (48...57).contains($0) }) else { return nil }
            return digits.reduce(0) { $0 * 10 + Int($1 - 48) }
        }
        guard let y = value(0..<4), let m = value(5..<7), let d = value(8..<10),
              years.contains(y), (1...12).contains(m), (1...31).contains(d),
              let date = utc.date(from: DateComponents(year: y, month: m, day: d)),
              utc.component(.day, from: date) == d else { return nil }
        return Int(date.timeIntervalSince1970) / 86_400
    }

    public static func ymd(_ day: Int) -> String {
        guard (-100_000...200_000).contains(day) else { return "" }
        let parts = utc.dateComponents([.year, .month, .day], from: Date(timeIntervalSince1970: Double(day * 86_400)))
        return String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
    }

    public static func clockMinutes(_ text: String, allow2400: Bool = false) -> Int? {
        let b = Array(text.utf8)
        guard b.count == 5, b[2] == 58, [0,1,3,4].allSatisfy({ (48...57).contains(b[$0]) }) else { return nil }
        let h = Int(b[0]-48) * 10 + Int(b[1]-48)
        let m = Int(b[3]-48) * 10 + Int(b[4]-48)
        return (h < 24 && m < 60) || (allow2400 && h == 24 && m == 0) ? h * 60 + m : nil
    }

    public static func elapsedMinutes(_ shift: PayShift) throws -> Int { try timeline(shift).count }

    static func timeline(_ shift: PayShift) throws -> [CivilMinute] {
        guard let day = dayNumber(shift.date), let start = clockMinutes(shift.startTime),
              let end = clockMinutes(shift.endTime, allow2400: true) else { throw PayInputError("Invalid shift date or clock time.") }
        if let zoneID = shift.timeZoneID {
            guard let zone = TimeZone(identifier: zoneID), shift.dstAdjustmentMinutes == nil else {
                throw PayInputError("Choose a valid workplace time zone and use elapsed time without a manual DST adjustment.")
            }
            let range = try zonedRange(shift, day: day, start: start, end: end, zone: zone)
            return stride(from: range.lowerBound, to: range.upperBound, by: 60).map { second in
                let offset = zone.secondsFromGMT(for: Date(timeIntervalSince1970: Double(second)))
                let local = second + offset
                let clock = positiveMod(local, 86_400)
                return CivilMinute(day: (local - clock) / 86_400, clock: clock / 60)
            }
        }
        let adjustment = shift.dstAdjustmentMinutes ?? 0
        guard (-120...120).contains(adjustment), shift.startFold == nil, shift.endFold == nil else {
            throw PayInputError("Invalid manual DST adjustment or missing workplace time zone.")
        }
        let duration = end > start ? end - start : 1440 + end - start
        let wall = (0..<duration).map { i in CivilMinute(day: day + (start + i) / 1440, clock: (start + i) % 1440) }
        if adjustment == 0 { return wall }
        if adjustment < 0 {
            let count = min(-adjustment, wall.count)
            var skip = Set(wall.indices.lazy.filter { (120..<180).contains(wall[$0].clock) }.prefix(count))
            for i in wall.indices.reversed() where skip.count < count { skip.insert(i) }
            return wall.indices.compactMap { skip.contains($0) ? nil : wall[$0] }
        }
        let repeated = wall.indices.filter { (60..<120).contains(wall[$0].clock) }.prefix(adjustment)
        let insertAt = (repeated.last ?? wall.count - 1) + 1
        var extra = repeated.map { wall[$0] }
        extra += Array(repeating: wall[wall.count-1], count: adjustment - extra.count)
        return Array(wall[..<insertAt]) + extra + Array(wall[insertAt...])
    }

    static func zonedRange(_ shift: PayShift, day: Int, start: Int, end: Int, zone: TimeZone) throws -> Range<Int> {
        let from = try instant(day: day, minute: start, zone: zone, fold: shift.startFold)
        let endDay = end <= start ? day + 1 : day
        let to: Int
        if end <= start, shift.endFold == 1,
           let repeated = try? instant(day: day, minute: end, zone: zone, fold: 1), repeated > from {
            to = repeated
        } else {
            to = try instant(day: endDay, minute: end, zone: zone, fold: shift.endFold)
        }
        guard to > from, to - from <= 172_800, (to - from) % 60 == 0 else {
            throw PayInputError("The elapsed interval must consist of whole minutes within two days.")
        }
        return from..<to
    }

    // A civil endpoint is valid only when its candidate UTC offset round-trips.
    private static func instant(day: Int, minute: Int, zone: TimeZone, fold: Int?) throws -> Int {
        let nominal = day * 86_400 + minute * 60
        let offsets = Set(stride(from: -36, through: 36, by: 6).map {
            zone.secondsFromGMT(for: Date(timeIntervalSince1970: Double(nominal + $0 * 3600)))
        })
        let candidates = offsets.map { nominal - $0 }.filter {
            $0 + zone.secondsFromGMT(for: Date(timeIntervalSince1970: Double($0))) == nominal
        }.sorted()
        guard !candidates.isEmpty else { throw PayInputError("This local time does not exist in the workplace time zone.") }
        if let fold {
            guard (0...1).contains(fold), fold < candidates.count else { throw PayInputError("Invalid occurrence of the local time.") }
            return candidates[fold]
        }
        guard candidates.count == 1 else { throw PayInputError("Choose the first or second occurrence of the repeated local time.") }
        return candidates[0]
    }
}
