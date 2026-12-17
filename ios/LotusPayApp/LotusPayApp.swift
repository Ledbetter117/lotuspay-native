import SwiftUI
import PayCore
import LotusData
import LotusReports

@main struct LotusPayApp: App {
    @StateObject private var book = PayBook()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(book)
                .tint(PetalTheme(book.ledger.theme).accent)
                .preferredColorScheme(book.ledger.theme == "moonlit-lotus" ? .dark : .light)
        }
    }
}

@MainActor final class PayBook: ObservableObject {
    @Published private(set) var ledger = Ledger()
    @Published private(set) var isReady = false
    @Published private(set) var generation = UUID()
    @Published private(set) var recoveryFiles: [URL] = []
    @Published private(set) var lastDiagnostic: SupportDiagnostic
    @Published private(set) var diagnosticHistory: [SupportDiagnostic]
    @Published private(set) var diagnosticIsTemporary = false
    @Published var failure: String?
    private var database: LocalLedgerStore?
    private let diagnosticStore: SupportDiagnosticStore?

    init() {
        var directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
            .appendingPathComponent("LotusPaySupport", isDirectory: true)
        #if DEBUG
        if let raw = ProcessInfo.processInfo.environment["LOTUSPAY_UI_TEST_STORE"], let id = UUID(uuidString: raw) {
            directory = directory?.appendingPathComponent("UITests").appendingPathComponent(id.uuidString)
        }
        #endif
        let store = directory.map {
            SupportDiagnosticStore(directory: $0,
                version: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
                build: Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String)
        }
        diagnosticStore = store
        let history = store?.loadHistory() ?? []
        diagnosticHistory = history
        lastDiagnostic = history.last ?? SupportDiagnostic()
    }

    func recordFailure(_ operation: SupportDiagnostic.Operation, _ error: Error) {
        let diagnostic = SupportDiagnostic(operation, error: error)
        lastDiagnostic = diagnostic
        diagnosticHistory = Array((diagnosticHistory + [diagnostic]).suffix(SupportDiagnosticStore.maxHistory))
        diagnosticIsTemporary = diagnosticStore?.save(diagnostic) != true
    }

    func open() {
        guard !isReady else { return }
        var directory: URL?
        do {
            #if DEBUG
            if let raw = ProcessInfo.processInfo.environment["LOTUSPAY_UI_TEST_STORE"], let id = UUID(uuidString: raw) {
                directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                    .appendingPathComponent("UITests").appendingPathComponent(id.uuidString)
                if ProcessInfo.processInfo.environment["LOTUSPAY_UI_TEST_FIXTURE"] == "unavailable" {
                    throw BackupError.damagedStore
                }
            }
            #endif
            let store = try LocalLedgerStore(directory: directory)
            var saved = try store.load()
            #if DEBUG
            if directory != nil, saved.jobs.isEmpty, ProcessInfo.processInfo.environment["LOTUSPAY_UI_TEST_FIXTURE"] == "stress" {
                saved = SampleLedger.stress(today: PayrollDates.today())
                try store.save(saved)
            }
            if directory != nil, saved.jobs.isEmpty, ProcessInfo.processInfo.environment["LOTUSPAY_UI_TEST_FIXTURE"] == "shift" {
                var job = PayJob(id: "test-job", name: "Test unit", employerGroupId: "test-employer",
                                 rateHistory: [PayRate(effectiveDate: "2000-01-01", baseRate: "40.00")])
                job.employer = "Test employer"
                saved.jobs.append(job)
                saved.shifts.append(PayShift(id: "eight-hours", jobId: job.id, date: PayrollDates.today(), startTime: "07:00", endTime: "15:00"))
                try store.save(saved)
            }
            #endif
            database = store
            ledger = saved
            generation = UUID()
            failure = nil
            isReady = true
        } catch {
            recordFailure(.openStore, error)
            recoveryFiles = (try? LocalLedgerStore.recoveryBackups(in: directory)) ?? []
            failure = "Your records could not be opened. Unlock your iPhone and try again. \(error.localizedDescription)"
        }
    }

    @discardableResult func change(_ edit: (inout Ledger) throws -> Void) -> Bool {
        guard let database, isReady else {
            recordFailure(.save, BackupError.storageUnavailable)
            return false
        }
        do {
            var next = ledger
            try edit(&next)
            guard next.revision < Int.max else { throw EntryError("This backup’s revision cannot be incremented.") }
            next.revision += 1
            try database.save(next)
            ledger = next
            generation = UUID()
            return true
        } catch {
            recordFailure(.save, error)
            failure = error.localizedDescription
            return false
        }
    }

    func replace(_ candidate: Ledger) throws {
        guard let database, isReady else { throw EntryError("Unlock the device and reopen LotusPay first.") }
        try database.replace(candidate)
        ledger = candidate
        generation = UUID()
    }

    func restorePrevious() throws {
        guard let database, isReady else { throw EntryError("Local storage is unavailable.") }
        ledger = try database.restorePrevious()
        generation = UUID()
    }
}

struct EntryError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

struct RootView: View {
    @EnvironmentObject var book: PayBook
    @State private var addShift = false
    @State private var addJob = false

    var body: some View {
        Group {
            if book.isReady {
                TabView {
                    NavigationStack { OverviewView(addShift: { addShift = true }, addJob: { addJob = true }) }
                        .tabItem { Label("Overview", systemImage: "leaf") }
                    NavigationStack { JobsView() }.tabItem { Label("Jobs", systemImage: "briefcase") }
                    NavigationStack { PaychecksView() }.tabItem { Label("Check My Pay", systemImage: "list.bullet.rectangle") }
                    NavigationStack { ProfileView() }.tabItem { Label("Profile", systemImage: "person.crop.circle") }
                }
                .sheet(isPresented: $addShift) { NavigationStack { ShiftEditor(ledger: book.ledger) } }
                .sheet(isPresented: $addJob) { NavigationStack { JobEditor(job: nil) } }
            } else if let error = book.failure {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        Label("Local records unavailable", systemImage: "lock")
                            .font(.title2.bold())
                        Text(error)
                        Button(action: book.open) {
                            Text("Retry").foregroundStyle(PetalTheme(book.ledger.theme).onAccent)
                        }.buttonStyle(.borderedProminent)
                        SupportReportButton(diagnostic: book.lastDiagnostic, history: book.diagnosticHistory, isTemporary: book.diagnosticIsTemporary)
                        ForEach(book.recoveryFiles, id: \.self) { file in
                            ShareLink(recoveryLabel(for: file, in: book.recoveryFiles), item: file)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding()
                }.petalChrome()
            } else {
                ProgressView("Opening LotusPay")
            }
        }
        .task { book.open() }
        .onChange(of: book.ledger.theme) { theme in
            // UIKit-backed menu pickers keep the launch tint, so theme changes also go to the window.
            let color = UIColor(PetalTheme(theme).accent)
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).forEach { $0.tintColor = color }
        }
        .alert("Couldn’t save the change", isPresented: Binding(
            get: { book.isReady && book.failure != nil }, set: { if !$0 { book.failure = nil } }
        )) { Button("OK") { book.failure = nil } } message: { Text(book.failure ?? "") }
    }

    private func recoveryLabel(for file: URL, in files: [URL]) -> String {
        let name = file.lastPathComponent
        if name.hasPrefix("PreImport-") {
            return "Save pre-import copy in Files"
        }
        if name.hasPrefix("AutoSave-") {
            let autoFiles = files.filter { $0.lastPathComponent.hasPrefix("AutoSave-") }
            if let index = autoFiles.firstIndex(of: file) {
                return "Save auto-save copy #\(index + 1) in Files"
            }
            return "Save auto-save copy in Files"
        }
        return "Save recovery copy in Files"
    }
}

enum Display {
    static func dollars(_ cents: Int64) -> String {
        let m = cents.magnitude
        let whole = String(m / 100)
        var grouped = ""
        let count = whole.count
        for (i, ch) in whole.enumerated() {
            if i > 0 && (count - i) % 3 == 0 { grouped.append(",") }
            grouped.append(ch)
        }
        return (cents < 0 ? "−$" : "$") + grouped + "." + String(format: "%02d", Int(m % 100))
    }
    static func money(_ raw: String, signed: Bool = true) -> String {
        if let cents = PayMoney.cents(raw, signed: signed) { return dollars(cents) }
        return "$" + raw
    }
    static func datePicker(_ label: String, value: Binding<String>) -> some View {
        DatePicker(label, selection: Binding(
            get: { PayrollDates.day(value.wrappedValue) ?? Date() },
            set: { value.wrappedValue = PayrollDates.stamp($0) }
        ), in: PayrollDates.day("1900-01-01")!...PayrollDates.day("2200-12-31")!, displayedComponents: .date)
        .environment(\.timeZone, TimeZone(secondsFromGMT: 0)!)
        .environment(\.calendar, Calendar(identifier: .gregorian))
    }
    static func hourPicker(_ label: String, value: Binding<String>) -> some View {
        let base = PayrollDates.day("2001-01-01")!
        return DatePicker(label, selection: Binding(
            get: {
                let minutes = PayCalendar.clockMinutes(value.wrappedValue, allow2400: true) ?? 0
                return base.addingTimeInterval(TimeInterval(minutes * 60))
            }, set: {
                let minutes = (Int(($0.timeIntervalSince(base) / 60).rounded()) % 1440 + 1440) % 1440
                value.wrappedValue = String(format: "%02d:%02d", minutes / 60, minutes % 60)
            }), displayedComponents: .hourAndMinute)
        .environment(\.timeZone, TimeZone(secondsFromGMT: 0)!)
    }
}

enum TextLimit {
    static func clamp(_ text: String, maxUTF16: Int) -> String {
        guard text.utf16.count > maxUTF16 else { return text }
        var count = 0
        var result = ""
        for ch in text {
            let size = ch.utf16.count
            if count + size > maxUTF16 { break }
            result.append(ch)
            count += size
        }
        return result
    }

    static func binding(_ source: Binding<String>, maxUTF16: Int) -> Binding<String> {
        Binding(
            get: { source.wrappedValue },
            set: { source.wrappedValue = clamp($0, maxUTF16: maxUTF16) }
        )
    }
}

struct PetalTheme {
    let accent: Color, canvas: Color, bar: Color, onAccent: Color
    init(_ id: String) {
        // Canvas and bar carry the theme across every screen; cards stay system white/black for text contrast.
        let colors: (Int, Int, Int, Int)
        switch id {
        case "lavender-lotus": colors = (0x654296, 0xEDE5F8, 0xDCCFF1, 0xFFFFFF)
        case "jade-pond": colors = (0x10685D, 0xE0F1EB, 0xC9E6DB, 0xFFFFFF)
        case "moonlit-lotus": colors = (0xF472B6, 0x140E1A, 0x2A1B36, 0x180814)
        default: colors = (0xA31B5B, 0xF9E6EF, 0xF2D0E1, 0xFFFFFF)
        }
        func color(_ rgb: Int) -> Color {
            Color(red: Double(rgb >> 16) / 255, green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
        }
        accent = color(colors.0)
        canvas = color(colors.1)
        bar = color(colors.2)
        onAccent = color(colors.3)
    }
    static let choices = [
        ("lotus-dawn", "Lotus Dawn"), ("lavender-lotus", "Lavender Lotus"),
        ("jade-pond", "Jade Pond"), ("moonlit-lotus", "Moonlit Lotus")
    ]
}

private struct PetalChrome: ViewModifier {
    @EnvironmentObject var book: PayBook
    func body(content: Content) -> some View {
        let theme = PetalTheme(book.ledger.theme)
        content
            .scrollContentBackground(.hidden)
            .background(theme.canvas)
            .toolbarBackground(theme.bar, for: .tabBar)
            .toolbarBackground(.visible, for: .tabBar)
    }
}

extension View {
    func petalChrome() -> some View { modifier(PetalChrome()) }
}

/// A dollar entry that shows "$", accepts "$1,250.50" and stores plain digits for the strict parser.
struct MoneyField: View {
    let label: String
    @Binding var text: String
    var keyboard: UIKeyboardType = .decimalPad
    var identifier = ""
    @FocusState private var focused: Bool
    var body: some View {
        HStack(spacing: 4) {
            Text("$").foregroundStyle(.secondary).accessibilityHidden(true)
            TextField(label, text: $text)
                .keyboardType(keyboard)
                .focused($focused)
                .onChange(of: focused) { isFocused in
                    // Tidy only after editing ends: rewriting while typing dropped keystrokes ("$1,042.5" saved as 1042.00).
                    if !isFocused { text = MoneyText.cleaned(text) }
                }
                .accessibilityLabel(label + " in dollars")
                .accessibilityIdentifier(identifier)
        }
    }
}
