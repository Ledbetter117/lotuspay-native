#if canImport(CoreData) && canImport(CryptoKit)
import CoreData
import CryptoKit
import Foundation

public final class LocalLedgerStore {
    private let directory: URL
    private let coordinator: NSPersistentStoreCoordinator
    private let context: NSManagedObjectContext
    private let tables: [String]
    private var lastGeneration = ""
    // Exercised by the Apple store tests at the last point before SQLite commit.
    var beforeCommit: (() throws -> Void)?

    public convenience init(directory: URL? = nil) throws {
        try self.init(directory: Self.location(directory), modelVersion: 2)
    }

    init(directory: URL, modelVersion: Int) throws {
        self.directory = directory
        let fm = FileManager.default
        let model = try Self.model(modelVersion)
        coordinator = NSPersistentStoreCoordinator(managedObjectModel: model)
        context = NSManagedObjectContext(concurrencyType: .privateQueueConcurrencyType)
        tables = model.entities.compactMap(\.name).filter { $0 != "StoreControl" }.sorted()
        let database = directory.appendingPathComponent("LotusPay.sqlite")
        let marker = directory.appendingPathComponent("initialized")
        do {
            try Self.protectDirectory(directory)
            let names = try fm.contentsOfDirectory(atPath: directory.path)
            let existing = names.contains(database.lastPathComponent)
            if !existing && names.contains(where: {
                $0 == "initialized" || $0.hasPrefix("LotusPay.sqlite-") || Self.isSnapshot($0)
            }) { throw BackupError.damagedStore }
            if existing {
                let metadata = try NSPersistentStoreCoordinator.metadataForPersistentStore(ofType: NSSQLiteStoreType,
                                            at: database, options: Self.options)
                if !model.isConfiguration(withName: nil, compatibleWithStoreMetadata: metadata) {
                    guard modelVersion == 2 else { throw BackupError.damagedStore }
                    let older = try Self.model(1)
                    guard older.isConfiguration(withName: nil, compatibleWithStoreMetadata: metadata) else {
                        throw BackupError.damagedStore
                    }
                    try Self.migrate(database, from: older, to: model, using: coordinator)
                }
            }
            _ = try coordinator.addPersistentStore(ofType: NSSQLiteStoreType, configurationName: nil,
                                                   at: database, options: Self.options)
            try Self.protectStoreFiles(in: directory)
            context.persistentStoreCoordinator = coordinator
            context.mergePolicy = NSErrorMergePolicy
            context.undoManager = nil
            try context.performAndWait {
                if !existing {
                    let control = NSEntityDescription.insertNewObject(forEntityName: "StoreControl", into: context)
                    control.setValue("ledger", forKey: "key")
                    control.setValue(UUID().uuidString, forKey: "generation")
                    try self.write(LedgerRows.split(Ledger()), existing: [:])
                    try context.save()
                }
                _ = try self.readCurrent()
                self.lastGeneration = try self.control().generation
            }
            if !names.contains(marker.lastPathComponent) { try Self.writeProtected(Data([1]), to: marker) }
        } catch {
            throw Self.publicError(error)
        }
    }

    public func load() throws -> Ledger {
        try perform {
            let ledger = try readCurrent()
            lastGeneration = try control().generation
            return ledger
        }
    }

    public func save(_ ledger: Ledger) throws { try persist(ledger, snapshot: false) }

    public func replace(_ ledger: Ledger) throws { try persist(ledger, snapshot: true) }

    public func restorePrevious() throws -> Ledger {
        try perform {
            let (record, generation) = try control()
            guard generation == lastGeneration else { throw BackupError.storeChanged }
            guard let path = record.value(forKey: "previousName") as? String,
                  let digest = record.value(forKey: "previousDigest") as? String else { throw BackupError.noPreviousImport }
            guard Self.isSnapshot(path) else { throw BackupError.damagedStore }
            let data = try Backup.read(from: directory.appendingPathComponent(path))
            guard Self.digest(data) == digest else { throw BackupError.damagedStore }
            let recovered = try Backup.decode(data)
            let existing = try fetchRows()
            _ = try LedgerRows.join(existing.map(\.row))
            try write(LedgerRows.split(recovered), existing: Dictionary(uniqueKeysWithValues: existing.map { ($0.row.id, $0.object) }))
            record.setValue(nil, forKey: "previousName")
            record.setValue(nil, forKey: "previousDigest")
            try commit(record)
            try? FileManager.default.removeItem(at: directory.appendingPathComponent(path))
            return recovered
        }
    }

    /// Makes independent, protected snapshots available to an explicit export even when SQLite cannot open.
    public static func recoveryBackups(in directory: URL? = nil) throws -> [URL] {
        let directory = try location(directory)
        let urls = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.creationDateKey])
        return urls.filter { isSnapshot($0.lastPathComponent) }.sorted {
            let a = try? $0.resourceValues(forKeys: [.creationDateKey]).creationDate
            let b = try? $1.resourceValues(forKeys: [.creationDateKey]).creationDate
            return (a ?? .distantPast) > (b ?? .distantPast)
        }
    }

    private func persist(_ ledger: Ledger, snapshot: Bool) throws {
        let desired = try LedgerRows.split(ledger)
        try perform {
            let (record, generation) = try control()
            let fetched = try fetchRows()
            let current = try LedgerRows.join(fetched.map(\.row))
            guard current != ledger else { lastGeneration = generation; return }
            guard generation == lastGeneration else { throw BackupError.storeChanged }
            let previous = snapshot ? record.value(forKey: "previousName") as? String : nil
            if let previous, !Self.isSnapshot(previous) { throw BackupError.damagedStore }
            var staged: URL?
            do {
                if snapshot {
                    let url = directory.appendingPathComponent("PreImport-\(UUID().uuidString).json")
                    let data = try Backup.encode(current)
                    try Self.writeProtected(data, to: url)
                    staged = url
                    record.setValue(url.lastPathComponent, forKey: "previousName")
                    record.setValue(Self.digest(data), forKey: "previousDigest")
                }
                try write(desired, existing: Dictionary(uniqueKeysWithValues: fetched.map { ($0.row.id, $0.object) }))
                try commit(record)
            } catch {
                if let staged { try? FileManager.default.removeItem(at: staged) }
                throw error
            }
            if let previous { try? FileManager.default.removeItem(at: directory.appendingPathComponent(previous)) }
        }
    }

    private func perform<T>(_ body: () throws -> T) throws -> T {
        do {
            return try context.performAndWait {
                // A fresh read of the protected sentinel also checks availability when SQLite has a warm cache.
                guard try Data(contentsOf: directory.appendingPathComponent("initialized")) == Data([1]) else {
                    throw BackupError.damagedStore
                }
                context.reset()
                try context.setQueryGenerationFrom(.current)
                do { return try body() }
                catch { context.rollback(); throw error }
            }
        } catch { throw Self.publicError(error) }
    }

    private func commit(_ record: NSManagedObject) throws {
        let next = UUID().uuidString
        record.setValue(next, forKey: "generation")
        try beforeCommit?()
        try context.save()
        lastGeneration = next
    }

    private func control() throws -> (object: NSManagedObject, generation: String) {
        let controls = try fetch("StoreControl")
        guard controls.count == 1, controls[0].value(forKey: "key") as? String == "ledger",
              let token = controls[0].value(forKey: "generation") as? String else { throw BackupError.damagedStore }
        return (controls[0], token)
    }

    private func readCurrent() throws -> Ledger { try LedgerRows.join(fetchRows().map(\.row)) }

    private func fetch(_ table: String) throws -> [NSManagedObject] {
        let request = NSFetchRequest<NSManagedObject>(entityName: table)
        request.returnsObjectsAsFaults = false
        request.shouldRefreshRefetchedObjects = true
        return try context.fetch(request)
    }

    private func fetchRows() throws -> [(row: LedgerRow, object: NSManagedObject)] {
        var found: [(row: LedgerRow, object: NSManagedObject)] = []
        var ids = Set<LedgerRowID>()
        for table in tables {
            for object in try fetch(table) {
                guard let owner = object.value(forKey: "ownerID") as? String, let key = object.value(forKey: "rowKey") as? String,
                      let position = object.value(forKey: "position") as? NSNumber else { throw BackupError.damagedStore }
                let id = LedgerRowID(table: table, owner: owner, key: key)
                guard ids.insert(id).inserted else { throw BackupError.damagedStore }
                var fields: Fields = [:]
                for (name, attribute) in object.entity.attributesByName where !Self.rowMetadata.contains(name) {
                    guard let value = object.value(forKey: name) else { continue }
                    if attribute.attributeType == .binaryDataAttributeType {
                        guard let bytes = value as? Data else { throw BackupError.damagedStore }
                        fields[name] = try JSONSerialization.jsonObject(with: bytes)
                    } else if attribute.attributeType == .booleanAttributeType {
                        guard let number = value as? NSNumber else { throw BackupError.damagedStore }
                        fields[name] = number.boolValue
                    } else { fields[name] = value }
                }
                found.append((LedgerRow(id: id, position: position.intValue, fields: fields), object))
            }
        }
        return found
    }

    private static let rowMetadata: Set<String> = ["rowKey", "ownerID", "position"]

    private func write(_ rows: [LedgerRow], existing: [LedgerRowID: NSManagedObject]) throws {
        var previous = existing
        for row in rows {
            guard tables.contains(row.id.table) else { throw BackupError.needsVersion2 }
            let object = previous.removeValue(forKey: row.id) ??
                NSEntityDescription.insertNewObject(forEntityName: row.id.table, into: context)
            let attributes = object.entity.attributesByName
            guard row.fields.keys.allSatisfy({ attributes[$0] != nil }) else { throw BackupError.needsVersion2 }
            var fields = row.fields
            fields["rowKey"] = row.id.key
            fields["ownerID"] = row.id.owner
            fields["position"] = row.position
            for (name, attribute) in attributes {
                let value: NSObject?
                if let input = fields[name], attribute.attributeType == .binaryDataAttributeType {
                    value = try JSONSerialization.data(withJSONObject: input, options: [.sortedKeys]) as NSData
                } else { value = fields[name] as? NSObject }
                if (object.value(forKey: name) as? NSObject) != value { object.setValue(value, forKey: name) }
            }
        }
        for removed in previous.values { context.delete(removed) }
    }
}

private extension LocalLedgerStore {
    static func model(_ version: Int) throws -> NSManagedObjectModel {
        guard let folder = Bundle.module.url(forResource: "LotusPay", withExtension: "momd"),
              let model = NSManagedObjectModel(contentsOf: folder.appendingPathComponent("LotusPay\(version).mom")) else {
            throw BackupError.storageUnavailable
        }
        return model
    }

    static func location(_ directory: URL?) throws -> URL {
        if let directory { return directory }
        return try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                           appropriateFor: nil, create: true).appendingPathComponent("LotusPay", isDirectory: true)
    }

    static var options: [AnyHashable: Any] {
        var values: [AnyHashable: Any] = [NSSQLitePragmasOption: ["journal_mode": "WAL", "synchronous": "FULL"]]
        #if os(iOS)
        values[NSPersistentStoreFileProtectionKey] = FileProtectionType.complete.rawValue
        #endif
        return values
    }

    static func migrate(_ database: URL, from older: NSManagedObjectModel, to newer: NSManagedObjectModel,
                        using coordinator: NSPersistentStoreCoordinator) throws {
        let work = database.deletingLastPathComponent().appendingPathComponent("Migration-\(UUID().uuidString)", isDirectory: true)
        try protectDirectory(work)
        defer { try? FileManager.default.removeItem(at: work) }
        let destination = work.appendingPathComponent("LotusPay.sqlite")
        let mapping = try NSMappingModel.inferredMappingModel(forSourceModel: older, destinationModel: newer)
        let migration = NSMigrationManager(sourceModel: older, destinationModel: newer)
        try migration.migrateStore(from: database, sourceType: NSSQLiteStoreType, options: options, with: mapping,
                                   toDestinationURL: destination, destinationType: NSSQLiteStoreType, destinationOptions: options)
        try coordinator.replacePersistentStore(at: database, destinationOptions: options, withPersistentStoreFrom: destination,
                                               sourceOptions: options, ofType: NSSQLiteStoreType)
    }

    static func protectDirectory(_ path: URL) throws {
        let fm = FileManager.default
        #if os(iOS)
        let attributes: [FileAttributeKey: Any] = [.protectionKey: FileProtectionType.complete]
        #else
        let attributes: [FileAttributeKey: Any] = [.posixPermissions: 0o700]
        #endif
        try fm.createDirectory(at: path, withIntermediateDirectories: true, attributes: attributes)
        try fm.setAttributes(attributes, ofItemAtPath: path.path)
        var protected = path
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try protected.setResourceValues(values)
    }

    static func protectStoreFiles(in directory: URL) throws {
        #if os(iOS)
        for item in try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        where item.lastPathComponent == "LotusPay.sqlite" || item.lastPathComponent.hasPrefix("LotusPay.sqlite-") {
            try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: item.path)
        }
        #endif
    }

    static func writeProtected(_ data: Data, to url: URL) throws {
        #if os(iOS)
        try data.write(to: url, options: [.atomic, .completeFileProtection])
        #else
        try data.write(to: url, options: .atomic)
        #endif
    }

    static func isSnapshot(_ name: String) -> Bool {
        guard name.hasPrefix("PreImport-"), name.hasSuffix(".json"), name.utf8.count == 51 else { return false }
        return UUID(uuidString: String(name.dropFirst(10).dropLast(5))) != nil
    }

    static func digest(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

    static func publicError(_ error: Error) -> Error {
        if let known = error as? BackupError { return known }
        var candidate: NSError? = error as NSError
        while let e = candidate {
            if e.domain == NSCocoaErrorDomain {
                if e.code == NSFileWriteOutOfSpaceError { return BackupError.storageFull }
                if e.code == NSFileReadNoPermissionError || e.code == NSFileWriteNoPermissionError { return BackupError.locked }
                if e.code == NSManagedObjectMergeError || e.code == NSPersistentStoreSaveConflictsError { return BackupError.storeChanged }
                if e.code == NSFileReadCorruptFileError { return BackupError.damagedStore }
            }
            if e.domain == NSPOSIXErrorDomain {
                if e.code == Int(ENOSPC) { return BackupError.storageFull }
                if e.code == Int(EACCES) || e.code == Int(EPERM) { return BackupError.locked }
            }
            if e.domain == "NSSQLiteErrorDomain" {
                if e.code == 13 { return BackupError.storageFull }
                if e.code == 11 || e.code == 26 { return BackupError.damagedStore }
            }
            candidate = e.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return BackupError.storageUnavailable
    }
}
#endif
