import SwiftUI
import PayCore
import LotusData
import LotusReports

struct ShiftEditor: View {
    @EnvironmentObject var book: PayBook
    @Environment(\.dismiss) private var dismiss
    @State private var draft: PayShift
    @State private var eligibleText: [String]
    @State private var error: String?
    @State private var askToDelete = false
    private let existing: Bool

    init(ledger: Ledger, shift: PayShift? = nil) {
        existing = shift != nil
        let lastJob = ledger.shifts.last?.jobId
        let available = ledger.jobs.filter { $0.archived != true }
        let chosen = available.first { $0.id == lastJob } ?? available.first
        var fresh = PayShift(id: UUID().uuidString, jobId: chosen?.id ?? "", date: PayrollDates.today(), startTime: "07:00", endTime: "19:00")
        fresh.timeZoneID = TimeZone.current.identifier
        _draft = State(initialValue: shift ?? fresh)
        _eligibleText = State(initialValue: (shift?.tags ?? []).map { $0.minutes.map(String.init) ?? "" })
    }

    var body: some View {
        Form {
            Section("Shift") {
                Picker("Job", selection: $draft.jobId) {
                    ForEach(book.ledger.jobs.filter { $0.archived != true || $0.id == draft.jobId }, id: \.id) { Text($0.name).tag($0.id) }
                }
                Display.datePicker("Start date", value: $draft.date)
                Display.hourPicker("Start time", value: $draft.startTime)
                Display.hourPicker("End time", value: $draft.endTime)
                DisclosureGroup("Enter 24-hour times") {
                    TextField("Start HH:mm", text: $draft.startTime).accessibilityIdentifier("start24h")
                        .textInputAutocapitalization(.never).keyboardType(.numbersAndPunctuation)
                    TextField("End HH:mm", text: $draft.endTime).accessibilityIdentifier("end24h")
                        .textInputAutocapitalization(.never).keyboardType(.numbersAndPunctuation)
                }.accessibilityIdentifier("clockEntry")
                if draft.endTime <= draft.startTime { Label("Ends the next day", systemImage: "moon") }
                Picker("Status", selection: $draft.status) {
                    Text("Worked").tag("worked"); Text("Scheduled").tag("scheduled"); Text("Cancelled").tag("cancelled")
                }
            }
            Section("Unpaid break") {
                HStack {
                    Text("Minutes"); Spacer()
                    TextField("0", value: $draft.unpaidBreakMinutes, format: .number)
                        .multilineTextAlignment(.trailing).keyboardType(.numberPad).frame(maxWidth: 90)
                        .accessibilityIdentifier("unpaidBreak")
                }
                if draft.unpaidBreakMinutes > 0 {
                    Text("If a break crosses a pay boundary, enter when it happened to complete the estimate.")
                        .font(.footnote)
                    ForEach((draft.timedBreaks ?? []).indices, id: \.self) { i in
                        VStack(alignment: .leading) {
                            Text("Break \(i + 1)").font(.headline)
                            TextField("Start, minutes after shift began", value: breakField(i, \.offsetMinutes), format: .number)
                                .keyboardType(.numberPad).accessibilityLabel("Break \(i + 1) starts after this many minutes")
                            TextField("Duration in minutes", value: breakField(i, \.minutes), format: .number)
                                .keyboardType(.numberPad).accessibilityLabel("Break \(i + 1) duration in minutes")
                        }
                    }.onDelete { indices in draft.timedBreaks?.remove(atOffsets: indices) }
                    Button("Add break timing") {
                        guard let part = ShiftEntry.nextBreak(for: draft) else {
                            error = "Check the shift times, total unpaid minutes and existing break timings before adding another."; return
                        }
                        draft.timedBreaks = (draft.timedBreaks ?? []) + [part]
                        error = nil
                    }
                }
            }
            Section("Charge, flip and other tags") {
                ForEach(draft.tags.indices, id: \.self) { i in
                    VStack(alignment: .leading) {
                        TextField("Tag, e.g. charge", text: $draft.tags[i].tagKey).textInputAutocapitalization(.never)
                        TextField("Eligible minutes (blank for entire shift)", text: Binding(
                            get: { eligibleText.indices.contains(i) ? eligibleText[i] : "" },
                            set: { if eligibleText.indices.contains(i) { eligibleText[i] = $0 } }
                        )).keyboardType(.numberPad)
                    }
                }.onDelete { draft.tags.remove(atOffsets: $0); eligibleText.remove(atOffsets: $0) }
                Button("Add tag") {
                    draft.tags.append(PayTag(tagKey: "", label: "")); eligibleText.append("")
                }.disabled(draft.tags.count >= 20)
            }
            DisclosureGroup("Time zone and clock changes") {
                TextField("Workplace time zone", text: Binding(get: { draft.timeZoneID ?? "" }, set: { draft.timeZoneID = $0.isEmpty ? nil : $0 }))
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                if draft.timeZoneID == nil {
                    Stepper("Legacy clock adjustment: \(draft.dstAdjustmentMinutes ?? 0) min",
                            value: Binding(get: { draft.dstAdjustmentMinutes ?? 0 }, set: { draft.dstAdjustmentMinutes = $0 }), in: -120...120, step: 30)
                } else {
                    foldPicker("Repeated start time", key: \.startFold)
                    foldPicker("Repeated end time", key: \.endFold)
                }
            }
            Section("Notes") { TextField("Optional shift notes", text: Binding(get: { draft.notes ?? "" }, set: { draft.notes = $0.isEmpty ? nil : $0 }), axis: .vertical) }
            if let error { Text(error).foregroundStyle(.red) }
            if existing { Button("Delete shift", role: .destructive) { askToDelete = true } }
        }
        .navigationTitle(existing ? "Edit shift" : "Log shift")
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) { Button("Save", action: save).accessibilityIdentifier("saveShift") }
        }
        .confirmationDialog("Delete this shift?", isPresented: $askToDelete) {
            Button("Delete shift", role: .destructive) {
                if book.change({ $0.shifts.removeAll { $0.id == draft.id } }) { dismiss() }
            }
        }
    }

    private func breakField(_ i: Int, _ key: WritableKeyPath<TimedBreak,Int>) -> Binding<Int> {
        Binding(get: {
            guard let breaks = draft.timedBreaks, breaks.indices.contains(i) else { return 0 }
            return breaks[i][keyPath: key]
        }, set: { value in
            guard draft.timedBreaks?.indices.contains(i) == true else { return }
            draft.timedBreaks?[i][keyPath: key] = value
        })
    }

    private func foldPicker(_ label: String, key: WritableKeyPath<PayShift,Int?>) -> some View {
        Picker(label, selection: Binding(get: { draft[keyPath: key] ?? -1 }, set: { draft[keyPath: key] = $0 < 0 ? nil : $0 })) {
            Text("Ask if ambiguous").tag(-1); Text("First occurrence").tag(0); Text("Second occurrence").tag(1)
        }
    }

    private func save() {
        guard !draft.jobId.isEmpty else { error = "Add a job before logging a shift."; return }
        if draft.unpaidBreakMinutes == 0 || draft.timedBreaks?.isEmpty == true { draft.timedBreaks = nil }
        for i in draft.tags.indices {
            do { draft.tags[i].minutes = try ShiftEntry.eligibleMinutes(eligibleText[i]) }
            catch { self.error = error.localizedDescription; return }
            draft.tags[i].tagKey = draft.tags[i].tagKey.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if draft.tags[i].label.isEmpty { draft.tags[i].label = draft.tags[i].tagKey }
        }
        do { try PayEngine.validateBreaks(draft) } catch { self.error = error.localizedDescription; return }
        if book.change({ state in
            if let i = state.shifts.firstIndex(where: { $0.id == draft.id }) { state.shifts[i] = draft }
            else { state.shifts.append(draft) }
        }) { dismiss() }
    }
}
