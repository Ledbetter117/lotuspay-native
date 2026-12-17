import SwiftUI
import PayCore
import LotusData
import LotusReports

struct PaychecksView: View {
    @EnvironmentObject var book: PayBook
    @State private var adding = false
    var body: some View {
        List {
            if book.ledger.jobs.isEmpty { Text("Add a job in Jobs to compare its paycheck.") }
            if book.ledger.paychecks.isEmpty && !book.ledger.jobs.isEmpty {
                Text("Enter the amount on your pay stub to compare it with the same job and pay period.")
            }
            ForEach(book.ledger.paychecks.sorted { $0.payday > $1.payday }) { check in
                NavigationLink { ComparisonView(check: check) } label: {
                    VStack(alignment: .leading) {
                        Text(book.ledger.jobs.first { $0.id == check.jobId }?.name ?? check.jobId).font(.headline)
                        Text("Paid \(check.payday) · \(check.amountType) \(Display.money(check.actualAmount))")
                    }
                }
            }
        }.navigationTitle("Check My Pay")
        .petalChrome()
        .toolbar { Button("Add paycheck") { adding = true }.disabled(book.ledger.jobs.isEmpty) }
        .sheet(isPresented: $adding) { NavigationStack { CheckEditor(ledger: book.ledger) } }
    }
}

private struct CheckEditor: View {
    @EnvironmentObject var book: PayBook
    @Environment(\.dismiss) var dismiss
    @State var check: Paycheck
    @State var error: String?
    let editing: Bool
    init(ledger: Ledger, existing: Paycheck? = nil) {
        editing = existing != nil
        let today = PayrollDates.today()
        let job = ledger.jobs.first
        let todayDate = PayrollDates.day(today)
        let window = job.flatMap { j in todayDate.flatMap { PayrollDates.period(j, on: $0) } }
        _check = State(initialValue: existing ?? Paycheck(id: UUID().uuidString, jobId: job?.id ?? "",
            periodStart: window?.start ?? today, periodEnd: window?.end ?? today, payday: window?.payday ?? today,
            amountType: "gross", actualAmount: ""))
    }
    var body: some View {
        Form {
            Picker("Job", selection: $check.jobId) {
                ForEach(book.ledger.jobs, id: \.id) { Text($0.name).tag($0.id) }
            }
            Display.datePicker("Period starts", value: $check.periodStart)
            Display.datePicker("Period ends", value: $check.periodEnd)
            Display.datePicker("Payday", value: $check.payday)
            Picker("Amount on the stub", selection: $check.amountType) {
                Text("Gross").tag("gross"); Text("Take-home").tag("net")
            }
            MoneyField(label: "Actual amount", text: $check.actualAmount, keyboard: .numbersAndPunctuation)
            if let error { Text(error).foregroundStyle(.red) }
            Button("Save paycheck") {
                if !editing && book.ledger.paychecks.count >= 1000 {
                    error = "You can save up to 1,000 paychecks."; return
                }
                check.actualAmount = MoneyText.canonical(check.actualAmount, signed: true)
                guard !check.jobId.isEmpty, book.ledger.jobs.contains(where: { $0.id == check.jobId }) else {
                    error = "Select a job for this paycheck."; return
                }
                guard PayCalendar.isPayrollDate(check.periodStart), PayCalendar.isPayrollDate(check.periodEnd),
                      PayCalendar.isPayrollDate(check.payday), check.periodStart <= check.periodEnd,
                      PayMoney.cents(check.actualAmount, signed: true) != nil else {
                    error = "Check the dates and enter the actual paycheck amount in dollars (for example 1042.50)."; return
                }
                if book.change({ state in
                    if let i = state.paychecks.firstIndex(where: { $0.id == check.id }) { state.paychecks[i] = check }
                    else if editing { throw EntryError("This paycheck changed. Reopen Check My Pay.") }
                    else { state.paychecks.append(check) }
                }) { dismiss() }
            }
        }.navigationTitle(editing ? "Edit paycheck" : "Add paycheck")
        .petalChrome()
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        .onChange(of: check.jobId) { id in
            guard !editing,
                  let job = book.ledger.jobs.first(where: { $0.id == id }),
                  let todayDate = PayrollDates.day(PayrollDates.today()),
                  let window = PayrollDates.period(job, on: todayDate) else { return }
            check.periodStart = window.start; check.periodEnd = window.end; check.payday = window.payday
        }
    }
}

private struct ComparisonView: View {
    @EnvironmentObject var book: PayBook
    @Environment(\.dismiss) var dismiss
    let check: Paycheck
    @State private var editing = false
    @State private var deleting = false
    var body: some View {
        let check = book.ledger.paychecks.first(where: { $0.id == self.check.id }) ?? self.check
        List {
            Section("Pay stub") {
                LabeledContent("Actual \(check.amountType)", value: Display.money(check.actualAmount))
                Text(check.periodStart + " – " + check.periodEnd)
            }
            if let job = book.ledger.jobs.first(where: { $0.id == check.jobId }) {
                let group = book.ledger.jobs.filter { $0.employerGroupId == job.employerGroupId }
                let ids = Set(group.map(\.id))
                let result = PayEngine.estimate(jobs: group, shifts: book.ledger.shifts.filter { ids.contains($0.jobId) },
                                                from: check.periodStart, through: check.periodEnd)
                let gross = result.perJobCents[job.id] ?? 0
                let whole = PayrollDates.matchesWholePeriod(job, from: check.periodStart, through: check.periodEnd)
                let expected = check.amountType == "gross"
                    ? gross
                    : LocalReports.takeHome(gross, job: job, profile: book.ledger.netProfile, from: check.periodStart, through: check.periodEnd)
                Section("Comparison") {
                    if !result.isComplete {
                        LabeledContent("Known gross subtotal", value: Display.dollars(gross))
                        ForEach(result.issues, id: \.self) { Text($0) }
                    } else if let expected, let actual = PayMoney.cents(check.actualAmount, signed: true) {
                        LabeledContent("Estimated \(check.amountType)", value: Display.dollars(expected))
                        let difference = actual.subtractingReportingOverflow(expected)
                        LabeledContent("Actual minus estimate", value: difference.overflow ? "Beyond supported range" : Display.dollars(difference.partialValue))
                        if check.amountType == "net" && !whole {
                            Text("Fixed per-paycheck deductions are prorated for this partial period.").font(.footnote).foregroundStyle(.secondary)
                        }
                        if actual != expected { Text("Review the hours, effective rate, premiums and deductions on this stub.") }
                    } else if check.amountType == "net" && !book.ledger.netProfile.enabled {
                        Text("Turn on Optional take-home estimate in Profile to compare take-home pay, or switch this paycheck to Gross.")
                    } else if check.amountType == "net" && expected == nil {
                        Text("Take-home estimate is unavailable for ranges longer than 10 pay periods.")
                    } else {
                        Text("Check the entered paycheck amount to compare it with this period’s estimate.")
                    }
                }
                Section("Estimated earnings") {
                    ForEach(Array(result.components.filter { $0.jobId == job.id }.enumerated()), id: \.offset) { _, component in
                        LabeledContent(component.label + " · " + component.date, value: Display.dollars(component.cents))
                    }
                }
            }
            Section {
                Button("Edit paycheck") { editing = true }
                Button("Delete paycheck", role: .destructive) { deleting = true }
            }
        }.navigationTitle("Paycheck detail")
        .petalChrome()
        .sheet(isPresented: $editing) { NavigationStack { CheckEditor(ledger: book.ledger, existing: check) } }
        .confirmationDialog("Delete this entered paycheck?", isPresented: $deleting) {
            Button("Delete paycheck", role: .destructive) {
                if book.change({ $0.paychecks.removeAll { $0.id == check.id } }) { dismiss() }
            }.accessibilityIdentifier("confirmDeletePaycheck")
        } message: { Text("The shifts and estimate history stay in your ledger.") }
    }
}
