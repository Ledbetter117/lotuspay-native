import Foundation

extension PayEngine {
    /// Up to 50 shift pairs. A warning never changes the entered hours or estimated pay.
    public static func overlapWarnings(shifts: [PayShift], from: String, through: String) -> [String] {
        guard shifts.count <= 5000, let first = PayCalendar.marginDayNumber(from), let last = PayCalendar.marginDayNumber(through),
              first <= last else { return [] }
        let window = (first * 86_400)..<((last + 1) * 86_400)
        struct Entry {
            let id: String
            let wall: Range<Int>
            let physical: Range<Int>?
            let zone: TimeZone?
        }
        let entries: [Entry] = shifts.compactMap { s in
            guard s.status != "cancelled", let d = PayCalendar.dayNumber(s.date), (first-2...last+2).contains(d),
                  let start = PayCalendar.clockMinutes(s.startTime), let end = PayCalendar.clockMinutes(s.endTime, allow2400: true) else { return nil }
            let a = d * 86_400 + start * 60
            let b = d * 86_400 + (end + (end <= start ? 1440 : 0)) * 60
            guard let zoneID = s.timeZoneID else { return Entry(id:s.id,wall:a..<b,physical:nil,zone:nil) }
            guard let zone = TimeZone(identifier: zoneID), let actual = try? PayCalendar.zonedRange(s, day:d, start:start,end:end,zone:zone) else { return nil }
            return Entry(id:s.id,wall:a..<b,physical:actual,zone:zone)
        }
        var result: [String] = []
        for actual in [true,false] {
            if !actual && entries.allSatisfy({ $0.zone != nil }) { continue }
            let sorted = entries.compactMap { e -> (Entry,Range<Int>)? in
                guard let range = actual ? e.physical : e.wall else { return nil }
                return (e,range)
            }.sorted { ($0.1.lowerBound,$0.0.id) < ($1.1.lowerBound,$1.0.id) }
            for i in sorted.indices {
                let (a, left) = sorted[i]
                for (b,right) in sorted[(i+1)...] {
                    if right.lowerBound >= left.upperBound { break }
                    if !actual && a.zone != nil && b.zone != nil { continue }
                    let overlap = max(left.lowerBound,right.lowerBound)..<min(left.upperBound,right.upperBound)
                    let inView: Bool
                    if actual {
                        inView = [a.zone,b.zone].compactMap { $0 }.contains { zone in
                            let early = overlap.lowerBound, late = overlap.upperBound-1
                            let localStart = early + zone.secondsFromGMT(for: Date(timeIntervalSince1970:Double(early)))
                            let localEnd = late + zone.secondsFromGMT(for: Date(timeIntervalSince1970:Double(late)))
                            return window.overlaps(min(localStart,localEnd)..<(max(localStart,localEnd)+1))
                        }
                    } else { inView = window.overlaps(overlap) }
                    guard inView else { continue }
                    if result.count == 50 {
                        result[49] += " Additional overlaps exist."
                        return result
                    }
                    let prefix = (a.zone == nil) != (b.zone == nil) ? "Possible wall-clock overlap" : "Overlapping shifts"
                    result.append("\(prefix): \(a.id) and \(b.id).")
                }
            }
        }
        return result
    }
}
