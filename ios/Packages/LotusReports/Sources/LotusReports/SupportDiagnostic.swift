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

    /// Formats the shareable zero-PII report, preserving the exact 3-line format for 0–1 events
    /// and appending the bounded closed-enum trail when multiple events have been recorded.
    public static func reportText(latest: SupportDiagnostic, history: [SupportDiagnostic],
                                  version: String?, build: String?, system: OperatingSystemVersion) -> String {
        let base = latest.text(version: version, build: build, system: system)
        let recorded = history.filter { $0 != SupportDiagnostic() }
        guard recorded.count > 1 else { return base }
        let bounded = Array(recorded.suffix(SupportDiagnosticStore.maxHistory))
        let trail = bounded.map(\.code).joined(separator: ", ")
        return base + "\nRecent codes (\(bounded.count)): \(trail)"
    }
}

public struct SupportDiagnosticStore {
    public static let maxHistory = 10
    private static let maxBytes = 1024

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
        loadHistory().last ?? SupportDiagnostic()
    }

    public func loadHistory() -> [SupportDiagnostic] {
        guard let release, let handle = try? FileHandle(forReadingFrom: file) else { return [] }
        defer { try? handle.close() }
        do {
            let data = try handle.read(upToCount: Self.maxBytes + 1) ?? Data()
            guard !data.isEmpty, data.count <= Self.maxBytes,
                  (try handle.read(upToCount: 1))?.isEmpty != false,
                  let value = String(data: data, encoding: .utf8) else { return [] }
            let lines = value.split(separator: "\n", omittingEmptySubsequences: false)
            guard (1...Self.maxHistory).contains(lines.count) else { return [] }
            var entries: [SupportDiagnostic] = []
            entries.reserveCapacity(lines.count)
            for line in lines {
                guard line.hasPrefix(release),
                      let valid = SupportDiagnostic(storedCode: line.dropFirst(release.count)) else {
                    return []
                }
                entries.append(valid)
            }
            return entries
        } catch { return [] }
    }

    public func save(_ diagnostic: SupportDiagnostic) -> Bool {
        guard let release, diagnostic != SupportDiagnostic() else { return false }
        var history = loadHistory()
        history.append(diagnostic)
        if history.count > Self.maxHistory {
            history = Array(history.suffix(Self.maxHistory))
        }
        let payload = history.map { release + $0.code }.joined(separator: "\n")
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            #if canImport(Darwin)
            var protected = directory
            var attributes = URLResourceValues()
            attributes.isExcludedFromBackup = true
            try protected.setResourceValues(attributes)
            #endif
            let data = Data(payload.utf8)
            #if os(iOS)
            try data.write(to: file, options: [.atomic, .completeFileProtection])
            #else
            try data.write(to: file, options: .atomic)
            #endif
            return true
        } catch { return false }
    }
}
