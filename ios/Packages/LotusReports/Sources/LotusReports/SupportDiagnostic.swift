import Foundation
import LotusData

public struct SupportDiagnostic: Equatable, Sendable {
    public enum Operation: String, Sendable {
        case openStore = "STORE_OPEN"
        case save = "LEDGER_SAVE"
        case readBackup = "BACKUP_READ"
        case exportBackup = "BACKUP_EXPORT"
        case importBackup = "BACKUP_IMPORT"
        case undoImport = "BACKUP_UNDO"
    }

    private enum Cause: String {
        case invalid = "INVALID_DATA", tooLarge = "TOO_LARGE", unsupportedVersion = "UNSUPPORTED_VERSION"
        case needsVersion2 = "NEEDS_VERSION_2", noPreviousImport = "NO_PREVIOUS_IMPORT", damagedStore = "DAMAGED_STORE"
        case storeChanged = "STORE_CHANGED", storageFull = "STORAGE_FULL", locked = "LOCKED"
        case storageUnavailable = "STORAGE_UNAVAILABLE", failed = "FAILED"
    }

    fileprivate let code: String

    public init() { code = "NONE" }

    public init(_ operation: Operation, error: Error) {
        let cause: Cause
        switch error as? BackupError {
        case .invalid: cause = .invalid
        case .tooLarge: cause = .tooLarge
        case .unsupportedVersion: cause = .unsupportedVersion
        case .needsVersion2: cause = .needsVersion2
        case .noPreviousImport: cause = .noPreviousImport
        case .damagedStore: cause = .damagedStore
        case .storeChanged: cause = .storeChanged
        case .storageFull: cause = .storageFull
        case .locked: cause = .locked
        case .storageUnavailable: cause = .storageUnavailable
        case nil: cause = .failed
        }
        code = operation.rawValue + "." + cause.rawValue
    }

    fileprivate init?(storedCode: Substring) {
        let parts = storedCode.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 2, let operation = Operation(rawValue: String(parts[0])),
              let cause = Cause(rawValue: String(parts[1])) else { return nil }
        code = operation.rawValue + "." + cause.rawValue
    }

    fileprivate static func releaseField(_ value: String?) -> String? {
        guard let value, value.utf8.count <= 32,
              value.range(of: #"\A[0-9]+(?:\.[0-9]+){0,2}(?:(?:d|a|b|fc)[0-9]+)?\z"#,
                          options: .regularExpression) != nil else { return nil }
        return value
    }

    public func text(version: String?, build: String?, system: OperatingSystemVersion) -> String {
        return "LotusPay \(Self.releaseField(version) ?? "unavailable") (build \(Self.releaseField(build) ?? "unavailable"))\n" +
               "iOS \(system.majorVersion).\(system.minorVersion).\(system.patchVersion)\nOperation code \(code)"
    }
}

public struct SupportDiagnosticStore {
    private let directory: URL
    private let release: String?
    private var file: URL { directory.appendingPathComponent("last-failure") }

    public init(directory: URL, version: String?, build: String?) {
        self.directory = directory
        if let version = SupportDiagnostic.releaseField(version), let build = SupportDiagnostic.releaseField(build) {
            release = version + "|" + build + "|"
        } else {
            release = nil
        }
    }

    public func load() -> SupportDiagnostic {
        guard let release, let handle = try? FileHandle(forReadingFrom: file) else { return SupportDiagnostic() }
        defer { try? handle.close() }
        do {
            let data = try handle.read(upToCount: 129) ?? Data()
            guard data.count <= 128, (try handle.read(upToCount: 1))?.isEmpty != false,
                  let value = String(data: data, encoding: .utf8), value.hasPrefix(release),
                  let valid = SupportDiagnostic(storedCode: value.dropFirst(release.count)) else { return SupportDiagnostic() }
            return valid
        } catch { return SupportDiagnostic() }
    }

    public func save(_ diagnostic: SupportDiagnostic) -> Bool {
        guard let release, diagnostic != SupportDiagnostic() else { return false }
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            #if canImport(Darwin)
            var protected = directory
            var attributes = URLResourceValues()
            attributes.isExcludedFromBackup = true
            try protected.setResourceValues(attributes)
            #endif
            let data = Data((release + diagnostic.code).utf8)
            #if os(iOS)
            try data.write(to: file, options: [.atomic, .completeFileProtection])
            #else
            try data.write(to: file, options: .atomic)
            #endif
            return true
        } catch { return false }
    }
}
