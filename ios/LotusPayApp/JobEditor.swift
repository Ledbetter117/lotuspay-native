import SwiftUI
import PayCore
import LotusReports

struct JobsView: View {
    @EnvironmentObject var book: PayBook
    @State private var adding = false
    var body: some View {
        List {
            if book.ledger.jobs.isEmpty { Text("Add the job where you worked your first shift.") }
            ForEach(book.ledger.jobs, id: \.id) { job in
                NavigationLink { JobEditor(job: job) } label: {
                    VStack(alignment: .leading) {
                        Text(job.name).font(.headline)
                        Text(job.employer + (job.archived == true ? " · archived" : ""))
                    }
                }
            }
        }.navigationTitle("Jobs")
        .toolbar { Button("Add job") { adding = true } }
        .sheet(isPresented: $adding) { NavigationStack { JobEditor(job: nil) } }
    }
}

struct JobEditor: View {
    @EnvironmentObject var book: PayBook
    @Environment(\.dismiss) private var dismiss
    @State private var draft: PayJob
    @State private var error: String?
    private let existing: Bool
    private let separateID: String
    init(job: PayJob?) {
        existing = job != nil
        let id = UUID().uuidString
        separateID = job == nil ? id : UUID().uuidString
        var new = PayJob(id: id, name: "", employerGroupId: id, rateHistory: [PayRate(effectiveDate: PayrollDates.today(), baseRate: "")])
        new.employer = ""
        new.payPeriodAnchorDate = PayrollDates.today()
        _draft = State(initialValue: job ?? new)
    }

    var body: some View {
        Form {
            Section("Job") {
                TextField("Job name", text: $draft.name).accessibilityIdentifier("jobName")
                TextField("Employer", text: $draft.employer).accessibilityIdentifier("employer")
                TextField("Facility", text: $draft.facility)
                TextField("Role", text: $draft.role)
                if existing { Toggle("Archive for new shifts", isOn: Binding(get: { draft.archived == true }, set: { draft.archived = $0 })) }
            }
            Section("Hourly rate history") {
                ForEach(draft.rateHistory.indices, id: \.self) { i in
                    VStack(alignment: .leading) {
                        TextField("Hourly rate in dollars", text: $draft.rateHistory[i].baseRate)
                            .keyboardType(.decimalPad).accessibilityIdentifier("baseRate\(i)")
                        Display.datePicker("Effective", value: $draft.rateHistory[i].effectiveDate)
                    }
                }
                Button("Add dated rate") { draft.rateHistory.append(PayRate(effectiveDate: PayrollDates.today(), baseRate: "")) }
                    .disabled(draft.rateHistory.count >= 50)
                if draft.rateHistory.count > 1 {
                    Button("Remove last rate", role: .destructive) { draft.rateHistory.removeLast() }
                }
            }
            Section("Pay calendar") {
                Picker("Paid", selection: $draft.payPeriodCadence) {
                    Text("Weekly").tag("weekly"); Text("Every two weeks").tag("biweekly")
                    Text("Twice a month").tag("semimonthly"); Text("Monthly").tag("monthly")
                }
                Display.datePicker("Known period start", value: $draft.payPeriodAnchorDate)
                Stepper("Payday \(draft.paydayOffsetDays) days after period", value: $draft.paydayOffsetDays, in: 0...31)
            }
            Section("Overtime") {
                Picker("Policy", selection: $draft.overtimePolicy) {
                    Text("Weekly, over 40 hours").tag("flsa_40")
                    Text("Hospital 8 and 80").tag("healthcare_8_80")
                    Text("California daily and weekly").tag("california_daily")
                    Text("None").tag("none")
                }
                Picker("Workweek starts", selection: $draft.workweekStartDay) {
                    ForEach(0..<7) { i in Text(Self.weekdays[i]).tag(i) }
                }
                let groups = groupsForPicker()
                Picker("Pool overtime with", selection: Binding(get: { draft.employerGroupId }, set: { chosen in
                    draft.employerGroupId = chosen
                    let members = book.ledger.jobs.filter { $0.id != draft.id && $0.employerGroupId == chosen }
                    if let first = members.first, PayEngine.poolConflict(jobs: members, for: first) == nil {
                        draft.overtimePolicy = first.overtimePolicy
                        draft.workweekStartDay = first.workweekStartDay
                    }
                })) {
                    ForEach(groups, id: \.0) { id, title in Text(title).tag(id) }
                }
                if let conflict = PayEngine.poolConflict(jobs: book.ledger.jobs, for: draft) {
                    Text(conflict + " Match the employer’s policy or select a separate workweek.").foregroundStyle(.red)
                    if draft.overtimePolicy == "healthcare_8_80", let other = book.ledger.jobs.first(where: {
                        $0.id != draft.id && $0.employerGroupId == draft.employerGroupId && $0.overtimePolicy == "healthcare_8_80"
                    }), other.payPeriodAnchorDate != draft.payPeriodAnchorDate {
                        Button("Use the shared 14-day anchor (\(other.payPeriodAnchorDate))") { draft.payPeriodAnchorDate = other.payPeriodAnchorDate }
                    }
                } else if book.ledger.jobs.contains(where: { $0.id != draft.id && $0.employerGroupId == draft.employerGroupId }) {
                    Text("All jobs in this group use the overtime settings shown above.").font(.footnote)
                }
                Picker("Untimed break in premium windows", selection: $draft.breakWindowPolicy) {
                    Text("Outside premium first").tag("non_window_first"); Text("Proportional").tag("proportional"); Text("Midpoint").tag("midpoint")
                }
            }
            Section("Pay rules") {
                ForEach(draft.payRules.indices, id: \.self) { i in
                    NavigationLink(draft.payRules[i].name.isEmpty ? "New pay rule" : draft.payRules[i].name) {
                        PayRuleForm(rule: $draft.payRules[i])
                    }
                }.onDelete { draft.payRules.remove(atOffsets: $0) }
                Button("Add pay rule") {
                    var rule = PayRule(id: UUID().uuidString, name: "", kind: "tag_hourly")
                    rule.effectiveDate = PayrollDates.today()
                    draft.payRules.append(rule)
                }.disabled(draft.payRules.count >= 60)
            }
            if let error { Text(error).foregroundStyle(.red).accessibilityLabel("Error: \(error)") }
        }.navigationTitle(existing ? "Edit job" : "Add job")
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) { Button("Save", action: save).accessibilityIdentifier("saveJob") }
        }
    }

    static let weekdays = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"]
    private func groupsForPicker() -> [(String, String)] {
        let others = book.ledger.jobs.filter { $0.id != draft.id }
        let solo = others.contains(where: { $0.employerGroupId == draft.employerGroupId }) ? separateID : draft.employerGroupId
        var groups = [(solo, "This job only")]
        for job in others where !groups.contains(where: { $0.0 == job.employerGroupId }) {
            groups.append((job.employerGroupId, "\(job.employer) · \(job.name)"))
        }
        return groups
    }
    private func save() {
        draft.name = draft.name.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.employer = draft.employer.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !draft.name.isEmpty, !draft.employer.isEmpty else { error = "Enter a job name and employer."; return }
        if let conflict = PayEngine.poolConflict(jobs: book.ledger.jobs, for: draft) { error = conflict; return }
        guard !draft.rateHistory.isEmpty, draft.rateHistory.allSatisfy({ PayMoney.cents($0.baseRate) != nil }),
              Set(draft.rateHistory.map(\.effectiveDate)).count == draft.rateHistory.count else {
            error = "Each rate needs a dollar amount and a different effective date."; return
        }
        for rule in draft.payRules {
            if let problem = RuleEntry.problem(rule) { error = problem; return }
        }
        if book.change({ state in
            if let i = state.jobs.firstIndex(where: { $0.id == draft.id }) { state.jobs[i] = draft }
            else { state.jobs.append(draft) }
        }) { dismiss() }
    }
}

private struct PayRuleForm: View {
    @Binding var rule: PayRule
    private func string(_ key: WritableKeyPath<PayRule,String?>) -> Binding<String> {
        Binding(get: { rule[keyPath: key] ?? "" }, set: { rule[keyPath: key] = $0.isEmpty ? nil : $0 })
    }
    private func clock(_ key: WritableKeyPath<PayRule,Int?>, fallback: Int, midnightAsEnd: Bool = false) -> Binding<String> {
        Binding(get: {
            let minute = (rule[keyPath: key] ?? fallback) % 1440
            return String(format: "%02d:%02d", minute / 60, minute % 60)
        }, set: {
            if let minute = PayCalendar.clockMinutes($0, allow2400: false) {
                rule[keyPath: key] = midnightAsEnd && minute == 0 ? 1440 : minute
            }
        })
    }
    var body: some View {
        Form {
            TextField("Rule name", text: $rule.name)
            Picker("Applies to", selection: Binding(get: { rule.kind }, set: { kind in
                var changed = rule; RuleEntry.changeKind(&changed, to: kind); rule = changed
            })) {
                Text("Tagged hours").tag("tag_hourly"); Text("Tag multiplier").tag("tag_multiplier")
                Text("Time window").tag("time_window"); Text("Holiday dates").tag("holiday_date"); Text("Flat amount").tag("flat_shift")
            }
            if RuleEntry.requiresTag(rule.kind) {
                TextField("Required shift tag", text: string(\.tagKey)).textInputAutocapitalization(.never)
            }
            if ["time_window","holiday_date"].contains(rule.kind) {
                Picker("Premium amount type", selection: Binding(get: { rule.multiplier != nil }, set: { multiple in
                    rule.multiplier = multiple ? "1.00" : nil; rule.ratePerHour = nil
                })) {
                    Text("Dollars per hour").tag(false); Text("Total multiplier").tag(true)
                }
            }
            if rule.kind == "flat_shift" {
                TextField("Amount in dollars", text: string(\.flatAmount)).keyboardType(.decimalPad)
            } else if rule.kind == "tag_multiplier" || (["time_window","holiday_date"].contains(rule.kind) && rule.multiplier != nil) {
                TextField("Total multiplier, e.g. 1.5", text: Binding(get: { rule.multiplier ?? "" }, set: { rule.multiplier = $0 }))
                    .keyboardType(.decimalPad)
            } else {
                TextField("Extra dollars per hour", text: string(\.ratePerHour)).keyboardType(.decimalPad)
            }
            if rule.kind == "time_window" {
                Display.hourPicker("Window starts", value: clock(\.windowStartMin, fallback: 1140))
                Display.hourPicker("Window ends", value: clock(\.windowEndMin, fallback: 420, midnightAsEnd: true))
                Picker("Qualification", selection: Binding(get: { rule.windowMode ?? "exact_overlap" }, set: { rule.windowMode = $0 })) {
                    Text("Minutes inside window").tag("exact_overlap"); Text("Majority of shift").tag("majority_shift")
                }
                Toggle("Continuous span across weekdays", isOn: Binding(get: { rule.spanStartDay != nil }, set: { enabled in
                    rule.spanStartDay = enabled ? 5 : nil; rule.spanEndDay = enabled ? 1 : nil
                }))
                if rule.spanStartDay != nil {
                    Picker("Span starts", selection: Binding(get: { rule.spanStartDay ?? 5 }, set: { rule.spanStartDay = $0 })) {
                        ForEach(0..<7) { i in Text(JobEditor.weekdays[i]).tag(i) }
                    }
                    Picker("Span ends", selection: Binding(get: { rule.spanEndDay ?? 1 }, set: { rule.spanEndDay = $0 })) {
                        ForEach(0..<7) { i in Text(JobEditor.weekdays[i]).tag(i) }
                    }
                }
                ForEach(0..<7) { i in
                    Toggle(JobEditor.weekdays[i], isOn: Binding(get: { (rule.daysOfWeek ?? Array(0..<7)).contains(i) }, set: { on in
                        var days = Set(rule.daysOfWeek ?? Array(0..<7))
                        if on { days.insert(i) } else { days.remove(i) }
                        rule.daysOfWeek = days.count == 7 ? nil : days.sorted()
                    }))
                }
            }
            if rule.kind == "holiday_date" {
                TextField("Dates YYYY-MM-DD, separated by commas", text: Binding(get: { (rule.holidayDates ?? []).joined(separator: ",") }, set: {
                    rule.holidayDates = $0.split(separator: ",", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
                })).textInputAutocapitalization(.never)
            }
            Toggle("Include in regular overtime rate", isOn: $rule.includeInRegularRate)
            Picker("Stacking", selection: $rule.stacking) {
                Text("Add together").tag("stack"); Text("Highest in group").tag("replace_lower_in_group")
            }
            if rule.stacking == "replace_lower_in_group" { TextField("Exclusion group", text: string(\.exclusionGroup)) }
            TextField("Employer policy or source", text: string(\.sourceNote))
            Toggle("Effective from a specific date", isOn: Binding(get: { rule.effectiveDate != nil }, set: { rule.effectiveDate = $0 ? PayrollDates.today() : nil }))
            if rule.effectiveDate != nil {
                Display.datePicker("Rule effective date", value: Binding(get: { rule.effectiveDate ?? PayrollDates.today() }, set: { rule.effectiveDate = $0 }))
            }
        }.navigationTitle("Pay rule")
    }
}
