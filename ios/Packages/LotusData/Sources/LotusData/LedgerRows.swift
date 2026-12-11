import Foundation

typealias Fields = [String: Any]

struct LedgerRowID: Hashable {
    let table: String
    let owner: String
    let key: String
}

struct LedgerRow {
    let id: LedgerRowID
    let position: Int
    let fields: Fields
}

/// The same row projection is used for SQLite writes and recovery validation on reads.
enum LedgerRows {
    static func split(_ ledger: Ledger) throws -> [LedgerRow] {
        guard var root = try JSONSerialization.jsonObject(with: Backup.encode(ledger)) as? Fields,
              var net = root.removeValue(forKey: "netProfile") as? Fields,
              let deductions = net.removeValue(forKey: "perJobDeductions") as? [String: Fields] else {
            throw BackupError.damagedStore
        }
        root.removeValue(forKey: "schemaVersion")
        root.removeValue(forKey: "format")
        var rows: [LedgerRow] = []
        func put(_ table: String, _ owner: String, _ key: String, _ position: Int, _ fields: Fields) {
            rows.append(LedgerRow(id: .init(table: table, owner: owner, key: key), position: position, fields: fields))
        }
        func children(_ field: String, table: String, owner: String, in parent: inout Fields, keyedBy key: String? = nil) throws {
            guard let items = parent.removeValue(forKey: field) as? [Fields] else { throw BackupError.damagedStore }
            for (i, item) in items.enumerated() {
                let id = key.flatMap { item[$0] as? String } ?? String(i)
                put(table, owner, id, i, item)
            }
        }
        guard let jobs = root.removeValue(forKey: "jobs") as? [Fields],
              let shifts = root.removeValue(forKey: "shifts") as? [Fields] else { throw BackupError.damagedStore }
        for (i, var job) in jobs.enumerated() {
            guard let id = job["id"] as? String else { throw BackupError.damagedStore }
            try children("rateHistory", table: "Rate", owner: id, in: &job, keyedBy: "effectiveDate")
            try children("payRules", table: "PayRule", owner: id, in: &job, keyedBy: "id")
            put("Job", "", id, i, job)
        }
        for (i, var shift) in shifts.enumerated() {
            guard let id = shift["id"] as? String else { throw BackupError.damagedStore }
            try children("tags", table: "ShiftTag", owner: id, in: &shift)
            if shift["timedBreaks"] != nil {
                shift["hasTimedBreaks"] = true
                try children("timedBreaks", table: "TimedBreak", owner: id, in: &shift)
            }
            put("Shift", "", id, i, shift)
        }
        try children("paychecks", table: "Paycheck", owner: "", in: &root, keyedBy: "id")
        try children("historicalEstimates", table: "HistoricalEstimate", owner: "", in: &root, keyedBy: "id")
        try children("corrections", table: "Correction", owner: "", in: &root, keyedBy: "id")
        for (i, id) in deductions.keys.sorted().enumerated() { put("Deduction", "", id, i, deductions[id]!) }
        put("NetProfile", "", "settings", 0, net)
        put("LedgerSettings", "", "settings", 0, root)
        return rows
    }

    static func join(_ rows: [LedgerRow]) throws -> Ledger {
        struct Family: Hashable { let table: String; let owner: String }
        var grouped = Dictionary(grouping: rows) { Family(table: $0.id.table, owner: $0.id.owner) }
        func take(_ table: String, owner: String = "", keyField: String? = nil, numbered: Bool = false) throws -> [LedgerRow] {
            let batch = (grouped.removeValue(forKey: Family(table: table, owner: owner)) ?? []).sorted { $0.position < $1.position }
            var keys: Set<String> = []
            for (i, row) in batch.enumerated() {
                guard row.position == i, keys.insert(row.id.key).inserted,
                      !numbered || row.id.key == String(i),
                      keyField == nil || (row.fields[keyField!] as? String) == row.id.key else { throw BackupError.damagedStore }
            }
            return batch
        }
        func settings(_ table: String) throws -> Fields {
            let found = try take(table)
            guard found.count == 1, found[0].id.key == "settings" else { throw BackupError.damagedStore }
            return found[0].fields
        }
        var root = try settings("LedgerSettings")
        var net = try settings("NetProfile")
        var deductions: [String: Fields] = [:]
        for row in try take("Deduction") { deductions[row.id.key] = row.fields }
        net["perJobDeductions"] = deductions
        root["netProfile"] = net
        root["schemaVersion"] = 2
        root["format"] = "lotuspay-native"
        root["jobs"] = try take("Job", keyField: "id").map { row -> Fields in
            var fields = row.fields
            fields["rateHistory"] = try take("Rate", owner: row.id.key, keyField: "effectiveDate").map(\.fields)
            fields["payRules"] = try take("PayRule", owner: row.id.key, keyField: "id").map(\.fields)
            return fields
        }
        root["shifts"] = try take("Shift", keyField: "id").map { row -> Fields in
            var fields = row.fields
            fields["tags"] = try take("ShiftTag", owner: row.id.key, numbered: true).map(\.fields)
            if (fields.removeValue(forKey: "hasTimedBreaks") as? Bool) == true {
                fields["timedBreaks"] = try take("TimedBreak", owner: row.id.key, numbered: true).map(\.fields)
            }
            return fields
        }
        root["paychecks"] = try take("Paycheck", keyField: "id").map(\.fields)
        root["historicalEstimates"] = try take("HistoricalEstimate", keyField: "id").map(\.fields)
        root["corrections"] = try take("Correction", keyField: "id").map(\.fields)
        guard grouped.isEmpty else { throw BackupError.damagedStore }
        return try Backup.decode(JSONSerialization.data(withJSONObject: root, options: [.withoutEscapingSlashes]))
    }
}
