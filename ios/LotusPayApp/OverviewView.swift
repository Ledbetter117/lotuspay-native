import SwiftUI
import LotusReports
import LotusData
import PayCore

struct OverviewView: View {
    @EnvironmentObject var book: PayBook
    let addShift: () -> Void
    let addJob: () -> Void
    @State private var basis: ReportBasis = .earned
    @State private var asOf = PayrollDates.today()
    @State private var rows: [ReportRow] = []
    @State private var displayedKey: ReportKey?
    @State private var overlaps: [String] = []
    @State private var edit: PayShift?
    @State private var showingShareQR = false

    var body: some View {
        List {
            Section {
                if book.ledger.jobs.isEmpty {
                    Label("Start with your job", systemImage: "leaf.fill").font(.title2.bold())
                    Text("Enter your rate and workweek once. Your shifts and pay stay on this iPhone.")
                    Button(action: addJob) {
                        Text("Add first job").foregroundStyle(PetalTheme(book.ledger.theme).onAccent)
                    }.buttonStyle(.borderedProminent)
                    Button("Try with sample jobs") {
                        book.change { SampleLedger.add(to: &$0, today: PayrollDates.today()) }
                    }.accessibilityIdentifier("loadSamples")
                    Text("Loads three made-up nursing jobs with differentials and shifts. Edit or delete them any time on the Jobs tab.")
                        .font(.footnote).foregroundStyle(.secondary)
                } else {
                    let incomplete = rows.contains { !$0.issues.isEmpty }
                    if displayedKey == key {
                        Text(incomplete ? "Known gross subtotal" : "Estimated gross pay").font(.headline)
                        Text(LocalReports.grossTotal(rows).map(Display.dollars) ?? "Amount exceeds supported range")
                            .font(.system(.largeTitle, design: .rounded).bold()).monospacedDigit()
                            .accessibilityIdentifier("grossTotal")
                    } else { ProgressView("Calculating pay") }
                    Button(action: addShift) {
                        Label("Log shift", systemImage: "plus").foregroundStyle(PetalTheme(book.ledger.theme).onAccent)
                    }.buttonStyle(.borderedProminent).disabled(!book.ledger.jobs.contains { $0.archived != true })
                    Picker("Show", selection: $basis) {
                        ForEach(ReportBasis.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                    }
                    Display.datePicker("As of", value: $asOf)
                }
            }
            if displayedKey == key && !rows.isEmpty {
                Section("By job") {
                    ForEach(rows, id: \.job.id) { row in
                        NavigationLink { JobReportView(row: row) } label: {
                            VStack(alignment: .leading) {
                                Text(row.job.name).font(.headline)
                                Text(row.job.employer).font(.subheadline)
                                if row.exceedsRange { Text("Amount exceeds supported range") }
                                else { Text("\(row.issues.isEmpty ? "Estimated gross" : "Known subtotal") \(Display.dollars(row.gross))") }
                            }
                        }
                    }
                }
            }
            if displayedKey == key && !overlaps.isEmpty {
                Section("Overlapping shifts") { ForEach(overlaps, id: \.self) { Text($0) } }
            }
            if !book.ledger.shifts.isEmpty {
                Section("Shifts") {
                    ForEach(book.ledger.shifts.sorted(by: { ($0.date, $0.startTime, $0.id) > ($1.date, $1.startTime, $1.id) }), id: \.id) { shift in
                        Button {
                            edit = shift
                        } label: {
                            VStack(alignment: .leading) {
                                Text(book.ledger.jobs.first { $0.id == shift.jobId }?.name ?? shift.jobId).font(.headline)
                                Text("\(shift.date) · \(shift.startTime)–\(shift.endTime)")
                                if shift.status != "worked" { Text(shift.status.capitalized).font(.caption) }
                            }
                        }.accessibilityIdentifier("shift-\(shift.id)")
                    }
                }
            }
        }
        .petalChrome()
        .navigationTitle("LotusPay")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    showingShareQR = true
                } label: {
                    Label("Share App", systemImage: "qrcode")
                }
                .accessibilityIdentifier("overviewShareQRButton")
            }
        }
        .sheet(isPresented: $showingShareQR) {
            ShareLotusPayQRSheet()
        }
        .task(id: key) {
            let snapshot = book.ledger, requested = key
            let date = PayrollDates.day(requested.asOf) ?? Date()
            let calculation = Task.detached(priority: .userInitiated) {
                let result = LocalReports.rows(snapshot, basis: requested.basis, on: date)
                let periods = result.flatMap(\.windows)
                var warnings: [String] = []
                if let first = periods.map(\.start).min(), let last = periods.map(\.end).max() {
                    warnings = PayEngine.overlapWarnings(shifts: snapshot.shifts, from: first, through: last)
                }
                return (result, warnings)
            }
            let result = await withTaskCancellationHandler(operation: { await calculation.value }, onCancel: { calculation.cancel() })
            guard !Task.isCancelled, key == requested else { return }
            rows = result.0
            overlaps = result.1
            displayedKey = requested
        }
        .sheet(isPresented: Binding(get: { edit != nil }, set: { if !$0 { edit = nil } })) {
            if let edit { NavigationStack { ShiftEditor(ledger: book.ledger, shift: edit) } }
        }
    }

    private var key: ReportKey { ReportKey(generation: book.generation, basis: basis, asOf: asOf) }
    private struct ReportKey: Equatable, Sendable {
        let generation: UUID, basis: ReportBasis, asOf: String
    }
}

struct JobReportView: View {
    let row: ReportRow
    var body: some View {
        List {
            Section("Pay estimate") {
                LabeledContent(row.issues.isEmpty ? "Gross" : "Known subtotal", value: row.exceedsRange ? "Beyond supported range" : Display.dollars(row.gross))
                if row.forecast != 0 && row.forecastIssues.isEmpty { LabeledContent("Additional scheduled pay", value: Display.dollars(row.forecast)) }
                if let net = row.net { LabeledContent("Estimated take-home", value: Display.dollars(net)) }
                ForEach(row.windows, id: \.start) { window in
                    Text(window.start + " – " + window.end + (window.payday.isEmpty ? "" : " · paid " + window.payday)).font(.footnote)
                }
            }
            if !row.issues.isEmpty {
                Section("Needs attention") { ForEach(row.issues, id: \.self) { Text($0) } }
            }
            if !row.forecastIssues.isEmpty {
                Section("Scheduled estimate needs attention") { ForEach(row.forecastIssues, id: \.self) { Text($0) } }
            }
            Section("How it was calculated") {
                ForEach(Array(row.components.enumerated()), id: \.offset) { _, line in
                    // Split so the Xcode 26.6 type checker stays within its budget on one long expression.
                    let through: String = line.throughDate.map { " – " + $0 } ?? ""
                    let minutes: String = line.minutesAreExact ? " · \(line.minutes) min" : " · Combined premiums"
                    let rate: String = line.rateCentsPerHour.map { " at \(Display.dollars($0))/hr" } ?? ""
                    VStack(alignment: .leading) {
                        Text(line.label).font(.headline)
                        Text(line.date + through + minutes + rate)
                        Text(Display.dollars(line.cents)).monospacedDigit()
                    }
                }
            }
        }.navigationTitle(row.job.name)
        .petalChrome()
    }
}
