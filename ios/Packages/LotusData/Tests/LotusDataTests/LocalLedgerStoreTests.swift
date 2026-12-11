#if canImport(CoreData) && canImport(CryptoKit)
import CoreData
import Foundation
import XCTest
@testable import LotusData

final class LocalLedgerStoreTests: XCTestCase {
    private var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("LotusPayTests-\(UUID().uuidString)", isDirectory: true)
    }

    override func tearDownWithError() throws {
        if FileManager.default.fileExists(atPath: directory.path) { try FileManager.default.removeItem(at: directory) }
    }

    func testBlankFirstInstallSaveEditRelaunchAndSecondInstallRestore() throws {
        let imported = try Backup.decode(legacyFixture())
        let exported = try autoreleasepool { () throws -> Data in
            let store = try LocalLedgerStore(directory: directory)
            XCTAssertEqual(try store.load(), Ledger())
            try store.replace(imported)
            var changed = try store.load()
            changed.shifts[0].endTime = "17:00"
            try store.save(changed)
            XCTAssertEqual(try store.load().shifts[0].id, imported.shifts[0].id)
            XCTAssertEqual(try store.load().corrections.first?.newCents, 216000)
            return try Backup.encode(changed)
        }
        let reopened = try LocalLedgerStore(directory: directory)
        let saved = try reopened.load()
        XCTAssertEqual(saved.shifts[0].endTime, "17:00")
        XCTAssertEqual(saved.paychecks[0].actualAmount, "2100.00")
        let second = try LocalLedgerStore(directory: directory.appendingPathComponent("SecondInstall"))
        try second.replace(Backup.decode(exported))
        XCTAssertEqual(try second.load(), saved)
        XCTAssertEqual(try reopened.restorePrevious(), Ledger())
    }

    func testRepeatImportKeepsOriginalUndoAndFailureRollsBackEveryTable() throws {
        let a = try Backup.decode(legacyFixture())
        var b = a
        b.paychecks[0].actualAmount = "1800.00"
        var c = b
        c.theme = "moonlit-lotus"
        c.shifts.removeLast()
        let store = try LocalLedgerStore(directory: directory)
        try store.save(a)
        try store.replace(b)
        let previous = try LocalLedgerStore.recoveryBackups(in: directory)
        XCTAssertEqual(previous.count, 1)
        XCTAssertEqual(try Backup.decode(Backup.read(from: previous[0])), a)
        try store.replace(b)
        XCTAssertEqual(try LocalLedgerStore.recoveryBackups(in: directory), previous)
        store.beforeCommit = { throw NSError(domain: NSCocoaErrorDomain, code: NSFileWriteOutOfSpaceError) }
        XCTAssertThrowsError(try store.replace(c)) { XCTAssertEqual($0 as? BackupError, .storageFull) }
        XCTAssertEqual(try LocalLedgerStore.recoveryBackups(in: directory), previous)
        XCTAssertEqual(try store.load(), b)
        XCTAssertEqual(try LocalLedgerStore(directory: directory).load(), b)
        XCTAssertThrowsError(try store.restorePrevious())
        XCTAssertEqual(try Backup.decode(Backup.read(from: previous[0])), a)
        store.beforeCommit = nil
        XCTAssertEqual(try store.restorePrevious(), a)
        XCTAssertEqual(try store.load(), a)
        XCTAssertThrowsError(try store.restorePrevious()) { XCTAssertEqual($0 as? BackupError, .noPreviousImport) }
        XCTAssertTrue(try LocalLedgerStore.recoveryBackups(in: directory).isEmpty)
    }

    func testTwoOpenStoresRejectAStaleWriter() throws {
        let first = try LocalLedgerStore(directory: directory)
        let second = try LocalLedgerStore(directory: directory)
        var firstEdit = try first.load()
        var staleEdit = try second.load()
        firstEdit.theme = "jade-pond"
        staleEdit.theme = "moonlit-lotus"
        try first.save(firstEdit)
        XCTAssertThrowsError(try second.save(staleEdit)) { XCTAssertEqual($0 as? BackupError, .storeChanged) }
        XCTAssertEqual(try second.load(), firstEdit)
    }

    func testModelOneMigratesToModelTwoAndAcceptsNativeTiming() throws {
        var original = try Backup.decode(legacyFixture())
        original.shifts.removeLast()
        original.corrections = []
        try autoreleasepool {
            let old = try LocalLedgerStore(directory: directory, modelVersion: 1)
            try old.save(original)
            XCTAssertEqual(try old.load(), original)
        }
        let upgraded = try LocalLedgerStore(directory: directory)
        XCTAssertEqual(try upgraded.load(), original)
        var native = original
        native.shifts[0].unpaidBreakMinutes = 30
        native.shifts[0].timedBreaks = [.init(offsetMinutes: 120, minutes: 30)]
        try upgraded.save(native)
        XCTAssertEqual(try LocalLedgerStore(directory: directory).load(), native)
    }

    func testTamperedSnapshotAndDamagedDatabaseNeverReplaceDataWithBlank() throws {
        let data = try Backup.decode(legacyFixture())
        var replacement = data
        replacement.theme = "lavender-lotus"
        let url = directory.appendingPathComponent("LotusPay.sqlite")
        let snapshot = try autoreleasepool { () throws -> URL in
            let store = try LocalLedgerStore(directory: directory)
            try store.save(data)
            try store.replace(replacement)
            let file = try XCTUnwrap(LocalLedgerStore.recoveryBackups(in: directory).first)
            try Backup.encode(Ledger()).write(to: file)
            XCTAssertThrowsError(try store.restorePrevious()) { XCTAssertEqual($0 as? BackupError, .damagedStore) }
            XCTAssertEqual(try store.load(), replacement)
            try Backup.encode(data).write(to: file)
            return file
        }
        let damaged = Data(repeating: 0xE3, count: 8192)
        try damaged.write(to: url, options: .atomic)
        XCTAssertThrowsError(try LocalLedgerStore(directory: directory))
        XCTAssertEqual(try Data(contentsOf: url), damaged)
        XCTAssertEqual(try LocalLedgerStore.recoveryBackups(in: directory), [snapshot])
        XCTAssertEqual(try Backup.decode(Backup.read(from: snapshot)), data)
    }

    func testDirectoryBackupExclusionAndFileProtection() throws {
        let store = try LocalLedgerStore(directory: directory)
        try store.replace(Backup.decode(legacyFixture()))
        XCTAssertEqual(try directory.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
        let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        XCTAssertTrue(files.contains { $0.lastPathComponent == "LotusPay.sqlite" })
        XCTAssertEqual(try LocalLedgerStore.recoveryBackups(in: directory).count, 1)
        #if os(iOS)
        for url in files {
            let attrs = try FileManager.default.attributesOfItem(atPath: url.path)
            XCTAssertEqual(attrs[.protectionKey] as? FileProtectionType, .complete, url.lastPathComponent)
        }
        #endif
    }
}
#endif
