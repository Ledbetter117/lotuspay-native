import Foundation
import LotusData
import XCTest
@testable import LotusReports

final class SupportDiagnosticTests: XCTestCase {
    private let system = OperatingSystemVersion(majorVersion: 18, minorVersion: 4, patchVersion: 1)

    func testCleanReportHasOnlyReleaseSystemAndOperation() {
        XCTAssertEqual(SupportDiagnostic().text(version: "1.1.0", build: "12fc1", system: system),
                       "LotusPay 1.1.0 (build 12fc1)\niOS 18.4.1\nOperation code NONE")
    }

    func testOperationAndFailureCodesExcludePrivateErrorContent() {
        let privateText = "Synthetic employer / private-file.json / 2100.00"
        let operations: [(SupportDiagnostic.Operation, String)] = [
            (.openStore, "STORE_OPEN"), (.save, "LEDGER_SAVE"), (.readBackup, "BACKUP_READ"),
            (.exportBackup, "BACKUP_EXPORT"), (.importBackup, "BACKUP_IMPORT"), (.undoImport, "BACKUP_UNDO")]
        let causes: [(Error, String)] = [
            (BackupError.invalid(privateText), "INVALID_DATA"), (BackupError.tooLarge, "TOO_LARGE"),
            (BackupError.unsupportedVersion, "UNSUPPORTED_VERSION"), (BackupError.needsVersion2, "NEEDS_VERSION_2"),
            (BackupError.noPreviousImport, "NO_PREVIOUS_IMPORT"), (BackupError.damagedStore, "DAMAGED_STORE"),
            (BackupError.storeChanged, "STORE_CHANGED"), (BackupError.storageFull, "STORAGE_FULL"),
            (BackupError.locked, "LOCKED"), (BackupError.storageUnavailable, "STORAGE_UNAVAILABLE"),
            (NSError(domain: privateText, code: 19, userInfo: [NSLocalizedDescriptionKey: privateText]), "FAILED")]
        for (operation, prefix) in operations {
            for (error, suffix) in causes {
                XCTAssertEqual(SupportDiagnostic(operation, error: error).text(version: "2.1", build: "3", system: system),
                               "LotusPay 2.1 (build 3)\niOS 18.4.1\nOperation code \(prefix).\(suffix)")
            }
        }
    }

    func testMalformedOrMissingMetadataCannotAddReportContent() {
        for invalid in [nil, "", "A person's name", "2.1\nsecret", String(repeating: "7", count: 100)] as [String?] {
            XCTAssertEqual(SupportDiagnostic().text(version: invalid, build: invalid, system: system),
                           "LotusPay unavailable (build unavailable)\niOS 18.4.1\nOperation code NONE")
        }
    }

    func testLatestDiagnosticSurvivesReopenOnlyInItsVersionAndBuild() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        func open(_ version: String = "1.1", _ build: String = "4") -> SupportDiagnosticStore {
            SupportDiagnosticStore(directory: directory, version: version, build: build)
        }
        XCTAssertEqual(open().load(), SupportDiagnostic())
        XCTAssertTrue(open().save(SupportDiagnostic(.undoImport, error: BackupError.noPreviousImport)))
        let latest = SupportDiagnostic(.readBackup, error: BackupError.invalid("Synthetic employer / 2100.00 / payroll.json"))
        XCTAssertTrue(open().save(latest))
        XCTAssertEqual(open().load(), latest)
        let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        XCTAssertEqual(files.map(\.lastPathComponent), ["last-failure"])
        let file = try XCTUnwrap(files.first)
        XCTAssertEqual(try Data(contentsOf: file), Data("1.1|4|BACKUP_READ.INVALID_DATA".utf8))
        XCTAssertEqual(open("1.2", "4").load(), SupportDiagnostic())
        XCTAssertEqual(open("1.1", "5").load(), SupportDiagnostic())
        XCTAssertEqual(open("malformed version", "4").load(), SupportDiagnostic())
        #if canImport(Darwin)
        XCTAssertEqual(try directory.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
        #endif
        #if os(iOS)
        let attributes = try FileManager.default.attributesOfItem(atPath: file.path)
        XCTAssertEqual(attributes[.protectionKey] as? FileProtectionType, .complete)
        #endif
    }

    func testMalformedStorageCannotBecomeReportTextAndWriteFailureIsVisible() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent("last-failure")
        let store = SupportDiagnosticStore(directory: directory, version: "1.1", build: "4")
        for invalid in ["", "1.1|4|NONE", "1.1|4|UNKNOWN.LOCKED", "1.1|4|STORE_OPEN.private path",
                        "1.1|4|STORE_OPEN.LOCKED.extra", "1.1|4|STORE_OPEN.LOCKED\nperson", "1.10|4|STORE_OPEN.LOCKED"] {
            try Data(invalid.utf8).write(to: file)
            XCTAssertEqual(store.load(), SupportDiagnostic())
        }
        for data in [Data([0xff]), Data(repeating: 65, count: 129)] {
            try data.write(to: file)
            XCTAssertEqual(store.load(), SupportDiagnostic())
        }
        let failure = SupportDiagnostic(.save, error: BackupError.locked)
        let blocked = SupportDiagnosticStore(directory: file, version: "1.1", build: "4")
        XCTAssertFalse(blocked.save(failure))
        XCTAssertFalse(SupportDiagnosticStore(directory: directory, version: nil, build: "4").save(failure))
        XCTAssertTrue(store.save(failure))
        XCTAssertEqual(store.load(), failure)
    }
}
