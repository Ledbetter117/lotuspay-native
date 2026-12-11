import SwiftUI
import UniformTypeIdentifiers
import PayCore
import LotusData
import LotusReports

private struct BackupFile: FileDocument {
    static var readableContentTypes: [UTType] { [.json] }
    let data: Data
    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws {
        guard let bytes = configuration.file.regularFileContents else { throw EntryError("Choose a JSON backup file.") }
        data = bytes
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

struct ProfileView: View {
    @EnvironmentObject var book: PayBook
    @State private var importing = false
    @State private var exporting = false
    @State private var document: BackupFile?
    @State private var pending: BackupPreview?
    @State private var checkingFile = false
    @State private var previewGeneration: UUID?
    @State private var undo = false
    @State private var message: String?
    var body: some View {
        Form {
            Section("Appearance") {
                Picker("Theme", selection: Binding(get: { book.ledger.theme }, set: { value in _ = book.change { $0.theme = value } })) {
                    ForEach(PetalTheme.choices, id: \.0) { id, label in Text(label).tag(id) }
                }
                Button(book.ledger.theme == "moonlit-lotus" ? "Use Lotus Dawn" : "Use Moonlit Lotus") {
                    _ = book.change { $0.theme = $0.theme == "moonlit-lotus" ? "lotus-dawn" : "moonlit-lotus" }
                }
            }
            Section("Pay estimates") {
                NavigationLink("Optional take-home estimate") { NetSettings(profile: book.ledger.netProfile) }
            }
            Section("Support") {
                SupportReportButton(diagnostic: book.lastDiagnostic, isTemporary: book.diagnosticIsTemporary)
            }
            Section("On this iPhone") {
                Text("LotusPay saves pay records on this device. Export a backup before changing phones or deleting the app.")
                Button("Export full backup") { export(version: 2) }
                Button("Export compatible web backup") { export(version: 1) }
                Button("Import backup from Files") { importing = true }.disabled(checkingFile)
                if checkingFile { ProgressView("Checking backup") }
                Button("Undo last import", role: .destructive) { undo = true }
                Text("Backup files contain your pay and notes. Choose On My iPhone in Files to keep the exported copy local.")
                    .font(.footnote)
                if book.ledger.isDemoData { Label("This ledger contains demo data.", systemImage: "testtube.2") }
            }
            if !book.ledger.historicalEstimates.isEmpty {
                Section("Historical estimates") {
                    ForEach(Array(book.ledger.historicalEstimates.enumerated()), id: \.offset) { _, estimate in
                        VStack(alignment: .leading) {
                            Text(estimate.periodStart + " – " + estimate.periodEnd).font(.headline)
                            Text(Display.dollars(estimate.amountCents) + " · " + estimate.origin)
                            Text(estimate.ruleVersion).font(.caption)
                        }
                    }
                }
            }
            if !book.ledger.corrections.isEmpty {
                Section("Imported estimate corrections") {
                    ForEach(book.ledger.corrections) { record in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(record.periodStart + " – " + record.periodEnd).font(.headline)
                            Text("\(record.origin.capitalized) \(Display.dollars(record.oldCents)) → \(Display.dollars(record.newCents))")
                            Text(record.reason)
                            Text(record.oldRuleVersion + " → " + record.newRuleVersion).font(.caption)
                        }
                    }
                }
            }
        }.navigationTitle("Profile")
        .fileImporter(isPresented: $importing, allowedContentTypes: [.json]) { outcome in
            do {
                let url = try outcome.get()
                checkingFile = true
                Task { @MainActor in
                    defer { checkingFile = false }
                    do {
                        let preview = try await Task.detached(priority: .userInitiated) {
                            let scoped = url.startAccessingSecurityScopedResource()
                            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                            return try Backup.preview(Backup.read(from: url))
                        }.value
                        previewGeneration = book.generation
                        pending = preview
                    } catch { backupFailed(.readBackup, error) }
                }
            } catch { backupFailed(.readBackup, error) }
        }
        .fileExporter(isPresented: $exporting, document: document, contentType: .json, defaultFilename: "LotusPay-backup") { result in
            if case .failure(let error) = result { backupFailed(.exportBackup, error) }
            document = nil
        }
        .sheet(isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } })) {
            if let preview = pending { NavigationStack { importReview(preview) } }
        }
        .confirmationDialog("Restore the records from immediately before the last import?", isPresented: $undo) {
            Button("Restore previous records", role: .destructive) {
                do { try book.restorePrevious(); message = "Previous records restored." } catch { backupFailed(.undoImport, error) }
            }
        } message: { Text("Later edits will be replaced. Export a full backup first if you want to keep them.") }
        .alert("Backup", isPresented: Binding(get: { message != nil }, set: { if !$0 { message = nil } })) {
            Button("OK") { message = nil }
        } message: { Text(message ?? "") }
    }

    private func backupFailed(_ operation: SupportDiagnostic.Operation, _ error: Error) {
        let fault = error as NSError
        guard !(fault.domain == NSCocoaErrorDomain && fault.code == NSUserCancelledError) else { return }
        book.recordFailure(operation, error)
        message = error.localizedDescription
    }

    private func export(version: Int) {
        do { document = BackupFile(data: try Backup.encode(book.ledger, version: version)); exporting = true }
        catch { backupFailed(.exportBackup, error) }
    }
    private func importReview(_ preview: BackupPreview) -> some View {
        List {
            Section("Current → incoming") {
                LabeledContent("Jobs", value: "\(book.ledger.jobs.count) → \(preview.ledger.jobs.count)")
                LabeledContent("Shifts", value: "\(book.ledger.shifts.count) → \(preview.ledger.shifts.count)")
                LabeledContent("Paychecks", value: "\(book.ledger.paychecks.count) → \(preview.ledger.paychecks.count)")
                Text("Backup version \(preview.sourceVersion).")
                if preview.ledger != book.ledger { Text("Replacement saves your current records as the undo point.") }
            }
            ForEach(preview.warnings, id: \.self) { Text($0) }
            ForEach(preview.ledger.corrections) { item in
                Text("\(item.periodStart) – \(item.periodEnd) · \(Display.dollars(item.oldCents)) → \(Display.dollars(item.newCents))")
            }
            if preview.ledger == book.ledger {
                Text("This backup matches the current ledger. The previous undo point is unchanged.")
                Button("Done") { pending = nil }
            } else { Button("Replace with this backup", role: .destructive) {
                guard previewGeneration == book.generation else {
                    book.recordFailure(.importBackup, BackupError.storeChanged)
                    pending = nil; message = "Your records changed. Reopen the backup to review it against the current ledger."; return
                }
                do { try book.replace(preview.ledger); pending = nil; message = "Backup imported." }
                catch { pending = nil; backupFailed(.importBackup, error) }
            } }
        }.navigationTitle("Review import")
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { pending = nil } } }
    }
}

struct SupportReportButton: View {
    let diagnostic: SupportDiagnostic
    let isTemporary: Bool
    @State private var showing = false

    var body: some View {
        Button("Support report") { showing = true }
            .sheet(isPresented: $showing) {
                let text = diagnostic.text(
                    version: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
                    build: Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String,
                    system: ProcessInfo.processInfo.operatingSystemVersion)
                NavigationStack {
                    Form {
                        Section {
                            Text(verbatim: text).textSelection(.enabled).accessibilityIdentifier("supportReportPreview")
                        } header: { Text("Report preview") } footer: {
                            Text(isTemporary
                                 ? "This iPhone could not save the code. Share it before closing LotusPay."
                                 : "The code identifies the last failure recorded by this LotusPay version and build. Choose where to share this text.")
                        }
                        ShareLink(item: text) { Label("Share report", systemImage: "square.and.arrow.up") }
                            .accessibilityIdentifier("shareSupportReport")
                        Section {
                            LabeledContent("Installed bundle ID") {
                                Text(verbatim: Bundle.main.bundleIdentifier ?? "Unavailable").textSelection(.enabled)
                            }.accessibilityIdentifier("supportBundleIdentifier")
                        } footer: { Text("Use this identifier to match this installation during an update. It is visible only on this screen.") }
                    }
                    .navigationTitle("Support report")
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showing = false } } }
                }
            }
    }
}

private struct NetSettings: View {
    @EnvironmentObject var book: PayBook
    @Environment(\.dismiss) var dismiss
    @State var profile: NetProfile
    var body: some View {
        Form {
            Toggle("Estimate take-home pay", isOn: $profile.enabled)
            if profile.enabled {
                Section("Withholding assumption") {
                    Text("Enter your effective withholding percentages in basis points. 100 basis points = 1%.")
                    number("Federal basis points", $profile.federalWithholdingBps)
                    number("State basis points", $profile.stateWithholdingBps)
                    Toggle("Include estimated FICA at 7.65%", isOn: $profile.includeFica)
                    Text("This estimate uses your inputs and a flat FICA rate. Annual caps and additional taxes can change the amount on a stub.").font(.footnote)
                }
                ForEach(book.ledger.jobs, id: \.id) { job in
                    Section(job.name) {
                        number("Retirement basis points", deduction(job.id, \.preTaxRetirementBps))
                        TextField("Pre-tax fixed dollars per paycheck", text: deduction(job.id, \.preTaxFixedPerPeriod)).keyboardType(.decimalPad)
                        TextField("Post-tax fixed dollars per paycheck", text: deduction(job.id, \.postTaxFixedPerPeriod)).keyboardType(.decimalPad)
                    }
                }
            }
            Button("Save settings") { if book.change({ $0.netProfile = profile }) { dismiss() } }
        }.navigationTitle("Take-home estimate")
    }

    private func number(_ label: String, _ binding: Binding<Int>) -> some View {
        HStack { Text(label); Spacer(); TextField(label, value: binding, format: .number).multilineTextAlignment(.trailing).keyboardType(.numberPad) }
    }
    private func deduction<T>(_ job: String, _ key: WritableKeyPath<JobDeductions,T>) -> Binding<T> {
        Binding(get: { (profile.perJobDeductions[job] ?? JobDeductions())[keyPath: key] }, set: {
            var value = profile.perJobDeductions[job] ?? JobDeductions()
            value[keyPath: key] = $0
            profile.perJobDeductions[job] = value
        })
    }
}
