import SwiftUI
import CoreImage
import CoreImage.CIFilterBuiltins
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
    @State private var showingLicense = false
    @State private var showingShareQR = false
    var body: some View {
        Form {
            Section("Share with another nurse") {
                Button {
                    showingShareQR = true
                } label: {
                    Label("Share LotusPay (QR Code)", systemImage: "qrcode")
                }
                .accessibilityIdentifier("shareLotusPayQRButton")
            }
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
                SupportReportButton(diagnostic: book.lastDiagnostic, history: book.diagnosticHistory, isTemporary: book.diagnosticIsTemporary)
            }
            Section("On this iPhone") {
                Text("LotusPay saves pay records on this device. Export a backup before changing phones or deleting the app.")
                Button("Export full backup") { exportFull() }
                Button("Export compatible web backup") { exportWeb() }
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
            Section("About & Disclaimer") {
                Text("LotusPay is a personal shift-pay estimator, not employer payroll software, legal advice, or tax advice. Provided \"AS IS\" under the MIT License without warranty. Always verify final pay against your official pay stub.")
                    .font(.footnote)
                Text("All shift records and backups stay on this iPhone with zero accounts, zero cloud sync, and zero tracking.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Button("View MIT License") { showingLicense = true }
                    .accessibilityIdentifier("viewMitLicenseButton")
            }
            .accessibilityIdentifier("aboutDisclaimerSection")
        }.navigationTitle("Profile")
        .petalChrome()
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
        .sheet(isPresented: $showingLicense) {
            NavigationStack {
                ScrollView {
                    Text(verbatim: Self.mitLicenseText)
                        .font(.footnote.monospaced())
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding()
                }
                .navigationTitle("MIT License")
                .petalChrome()
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showingLicense = false } } }
            }
        }
        .sheet(isPresented: $showingShareQR) {
            ShareLotusPayQRSheet()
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

    private static let mitLicenseText = """
    MIT License

    Copyright (c) 2026 LotusPay Contributors

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.
    """

    private func backupFailed(_ operation: SupportDiagnostic.Operation, _ error: Error) {
        let fault = error as NSError
        guard !(fault.domain == NSCocoaErrorDomain && fault.code == NSUserCancelledError) else { return }
        book.recordFailure(operation, error)
        message = error.localizedDescription
    }

    private func exportFull() {
        do { document = BackupFile(data: try Backup.encode(book.ledger, version: 2)); exporting = true }
        catch { backupFailed(.exportBackup, error) }
    }

    private func exportWeb() {
        do { document = BackupFile(data: try Backup.encodeWeb(book.ledger)); exporting = true }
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
        .petalChrome()
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { pending = nil } } }
    }
}

struct SupportReportButton: View {
    let diagnostic: SupportDiagnostic
    var history: [SupportDiagnostic] = []
    let isTemporary: Bool
    @State private var showing = false

    var body: some View {
        Button("Support report") { showing = true }
            .sheet(isPresented: $showing) {
                let text = SupportDiagnostic.reportText(
                    latest: diagnostic,
                    history: history,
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
                                 : (history.count > 1
                                    ? "These codes identify recent failures recorded by this LotusPay version and build. Choose where to share this text."
                                    : "The code identifies the last failure recorded by this LotusPay version and build. Choose where to share this text."))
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
                    .petalChrome()
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { showing = false } } }
                }
            }
    }
}

private struct NetSettings: View {
    @EnvironmentObject var book: PayBook
    @Environment(\.dismiss) var dismiss
    @State private var profile: NetProfile
    @State private var federalText: String
    @State private var stateText: String
    @State private var retirementText: [String: String]
    @State private var error: String?

    init(profile: NetProfile) {
        _profile = State(initialValue: profile)
        _federalText = State(initialValue: PercentText.display(profile.federalWithholdingBps))
        _stateText = State(initialValue: PercentText.display(profile.stateWithholdingBps))
        _retirementText = State(initialValue: profile.perJobDeductions.mapValues { PercentText.display($0.preTaxRetirementBps) })
    }

    var body: some View {
        Form {
            Toggle("Estimate take-home pay", isOn: $profile.enabled)
            if profile.enabled {
                Section("Withholding assumption") {
                    Text("Enter your estimated withholding percentages (for example, 12 for 12% or 3.8 for 3.8%).")
                    percentField("Federal withholding", text: $federalText)
                    percentField("State withholding", text: $stateText)
                    Toggle("Include estimated FICA at 7.65%", isOn: $profile.includeFica)
                    Text("This estimate uses your inputs and a flat FICA rate. Annual caps and additional taxes can change the amount on a stub.").font(.footnote)
                }
                ForEach(book.ledger.jobs, id: \.id) { job in
                    Section(job.name) {
                        percentField("Pre-tax retirement", text: retirementBinding(job.id))
                        MoneyField(label: "Pre-tax fixed per paycheck", text: deduction(job.id, \.preTaxFixedPerPeriod))
                        MoneyField(label: "Post-tax fixed per paycheck", text: deduction(job.id, \.postTaxFixedPerPeriod))
                    }
                }
            }
            if let error { Text(error).foregroundStyle(.red) }
            Button("Save settings", action: save)
        }.navigationTitle("Take-home estimate")
        .petalChrome()
        .alert("Can’t save settings yet", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK") { error = nil }
        } message: { Text(error ?? "") }
    }

    private func percentField(_ label: String, text: Binding<String>) -> some View {
        HStack {
            Text(label)
            Spacer()
            TextField("0", text: text)
                .multilineTextAlignment(.trailing)
                .keyboardType(.decimalPad)
                .frame(maxWidth: 90)
            Text("%").foregroundStyle(.secondary).accessibilityHidden(true)
        }
    }

    private func retirementBinding(_ jobID: String) -> Binding<String> {
        Binding(
            get: { retirementText[jobID] ?? PercentText.display((profile.perJobDeductions[jobID] ?? JobDeductions()).preTaxRetirementBps) },
            set: { retirementText[jobID] = $0 }
        )
    }

    private func deduction<T>(_ job: String, _ key: WritableKeyPath<JobDeductions,T>) -> Binding<T> {
        Binding(get: { (profile.perJobDeductions[job] ?? JobDeductions())[keyPath: key] }, set: {
            var value = profile.perJobDeductions[job] ?? JobDeductions()
            value[keyPath: key] = $0
            profile.perJobDeductions[job] = value
        })
    }

    private func save() {
        guard let federal = PercentText.bps(federalText, in: 0...6000) else {
            error = "Enter a federal withholding percentage between 0% and 60%."; return
        }
        guard let state = PercentText.bps(stateText, in: 0...2000) else {
            error = "Enter a state withholding percentage between 0% and 20%."; return
        }
        profile.federalWithholdingBps = federal
        profile.stateWithholdingBps = state
        let validJobIDs = Set(book.ledger.jobs.map(\.id))
        profile.perJobDeductions = profile.perJobDeductions.filter { validJobIDs.contains($0.key) }
        for job in book.ledger.jobs {
            var d = profile.perJobDeductions[job.id] ?? JobDeductions()
            let hasEntry = profile.perJobDeductions[job.id] != nil || retirementText[job.id] != nil
            guard hasEntry else { continue }
            let rawPct = retirementText[job.id] ?? PercentText.display(d.preTaxRetirementBps)
            guard let retirement = PercentText.bps(rawPct, in: 0...10000) else {
                error = "Enter a pre-tax retirement percentage between 0% and 100% for \(job.name)."; return
            }
            d.preTaxRetirementBps = retirement
            let preRaw = d.preTaxFixedPerPeriod.trimmingCharacters(in: .whitespacesAndNewlines)
            let postRaw = d.postTaxFixedPerPeriod.trimmingCharacters(in: .whitespacesAndNewlines)
            d.preTaxFixedPerPeriod = preRaw.isEmpty ? "0.00" : MoneyText.canonical(preRaw)
            d.postTaxFixedPerPeriod = postRaw.isEmpty ? "0.00" : MoneyText.canonical(postRaw)
            guard PayMoney.cents(d.preTaxFixedPerPeriod) != nil,
                  PayMoney.cents(d.postTaxFixedPerPeriod) != nil else {
                error = "Enter dollar amounts (for example 50.00) for fixed deductions on \(job.name)."; return
            }
            profile.perJobDeductions[job.id] = d
        }
        if book.change({ $0.netProfile = profile }) { dismiss() }
    }
}

enum NurseShareQR {
    static let installURLString = "https://ledbetter117.github.io/lotuspay-native/?install=1"
    static let installURL = URL(string: installURLString)!

    static func makeImage() -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(installURLString.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { return nil }
        let scaled = output.transformed(by: CGAffineTransform(scaleX: 10, y: 10))
        let context = CIContext()
        guard let cgImage = context.createCGImage(scaled, from: scaled.extent) else { return nil }
        return UIImage(cgImage: cgImage)
    }
}

struct ShareLotusPayQRSheet: View {
    @Environment(\.dismiss) private var dismiss
    private let qrImage = NurseShareQR.makeImage()

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 18) {
                    Text("Have another nurse point their iPhone Camera at this code — opens straight in Safari with a 2-tap Home Screen save.")
                        .font(.subheadline)
                        .multilineTextAlignment(.center)
                        .foregroundStyle(.secondary)

                    if let qrImage {
                        Image(uiImage: qrImage)
                            .interpolation(.none)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 220, height: 220)
                            .padding(16)
                            .background(Color.white)
                            .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 20, style: .continuous)
                                    .stroke(Color.secondary.opacity(0.25), lineWidth: 1)
                            )
                            .accessibilityLabel("QR code to install LotusPay on iPhone Safari")
                            .accessibilityIdentifier("shareQRCodeImage")
                    }

                    Text("ledbetter117.github.io/lotuspay-native")
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)

                    ShareLink(
                        item: NurseShareQR.installURL,
                        subject: Text("LotusPay — Nurse Shift Pay Planner"),
                        message: Text("Free offline iPhone shift-pay & overtime planner for nurses (no account needed):")
                    ) {
                        Label("Send Link (AirDrop / Text)", systemImage: "square.and.arrow.up")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .accessibilityIdentifier("shareLotusPayLinkButton")

                    Text("Shares only the blank app link — never your shifts, hospitals, or pay rates. Works offline even in Airplane Mode.")
                        .font(.footnote)
                        .multilineTextAlignment(.center)
                        .foregroundStyle(.secondary)
                }
                .padding()
            }
            .navigationTitle("Share LotusPay")
            .navigationBarTitleDisplayMode(.inline)
            .petalChrome()
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}
