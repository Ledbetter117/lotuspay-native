import Foundation

public enum PayMoney {
    public static func cents(_ text: String, signed: Bool = false) -> Int64? {
        decimalInteger(text, places: 2, maxWhole: 9, signed: signed)
    }

    public static func multiplierBps(_ text: String) -> Int64? {
        guard let n = decimalInteger(text, places: 4, maxWhole: 3, signed: false), n >= 10_000 else { return nil }
        return n
    }

    private static func decimalInteger(_ text: String, places: Int, maxWhole: Int, signed: Bool) -> Int64? {
        guard text.utf8.count <= maxWhole + places + 2 else { return nil }
        var digits = text[...]
        let negative = digits.first == "-"
        if negative && !signed { return nil }
        if negative || digits.first == "+" { digits = digits.dropFirst() }
        let fields = digits.split(separator: ".", omittingEmptySubsequences: false)
        guard (1...2).contains(fields.count), (1...maxWhole).contains(fields[0].count),
              fields.allSatisfy({ !$0.isEmpty && $0.utf8.allSatisfy { (48...57).contains($0) } }) else { return nil }
        let fraction = fields.count == 2 ? String(fields[1]) : ""
        guard fraction.count <= places, let n = Int64(String(fields[0]) + fraction + String(repeating: "0", count: places - fraction.count)) else { return nil }
        return negative ? -n : n
    }
}

// Integer-valued Decimal keeps the full v1 bounds on iOS 16. Even the largest
// overtime numerator (60 rules, 5,000 shifts, <48 hours each) has <38 digits.
enum Exact {
    static let scale = Decimal(600_000) // cents × minutes × basis points / (60 × 10,000)

    static func rounded(_ numerator: Decimal, _ denominator: Decimal) -> Decimal {
        if numerator < 0 { return -rounded(-numerator, denominator) }
        let whole = floorDivide(numerator, denominator)
        let remainder = numerator - whole * denominator
        return whole + (remainder * 2 >= denominator ? 1 : 0)
    }

    private static func floorDivide(_ numerator: Decimal, _ denominator: Decimal) -> Decimal {
        var quotient = numerator / denominator
        var whole = Decimal()
        NSDecimalRound(&whole, &quotient, 0, .down)
        return whole
    }

    static func roundedSum(_ a: Decimal, _ b: Decimal, _ c: Decimal, _ d: Decimal) -> Decimal {
        let first = floorDivide(a,b), second = floorDivide(c,d)
        // Only remainders share a denominator. Their cross-products fit the 38-digit bound.
        return first + second + rounded((a - first*b)*d + (c - second*d)*b, b*d)
    }

    static func int64(_ integer: Decimal) throws -> Int64 {
        guard !integer.isNaN, integer >= Decimal(Int64.min), integer <= Decimal(Int64.max) else {
            throw PayInputError("Amount exceeds the supported cent total.")
        }
        return NSDecimalNumber(decimal: integer).int64Value
    }
}
