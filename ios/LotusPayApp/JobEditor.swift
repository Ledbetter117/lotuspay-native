import SwiftUI
import PayCore
import LotusReports

struct JobsView: View {
    @EnvironmentObject var book: PayBook
    @State private var adding = false
    @State private var deleting: PayJob?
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
            }.onDelete { offsets in deleting = offsets.first.map { book.ledger.jobs[$0] } }
        }.navigationTitle("Jobs")
        .petalChrome()
        .toolbar { Button("Add job") { adding = true } }
        .sheet(isPresented: $adding) { NavigationStack { JobEditor(job: nil) } }
        .confirmationDialog("Delete \(deleting?.name ?? "job")?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible, presenting: deleting) { job in
            Button("Delete job and its records", role: .destructive) {
                book.change { LedgerEdits.deleteJob(job.id, from: &$0) }
                deleting = nil
            }
        } message: { job in
            let shifts = book.ledger.shifts.filter { $0.jobId == job.id }.count
            let checks = book.ledger.paychecks.filter { $0.jobId == job.id }.count
            Text("This also deletes \(shifts) shift(s) and \(checks) paycheck(s) for this job. To keep them, archive the job instead.")
        }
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
        let today = PayrollDates.today()
        let initialEffective = min("2020-01-01", today)
        var new = PayJob(id: id, name: "", employerGroupId: id, rateHistory: [PayRate(effectiveDate: initialEffective, baseRate: "")])
        new.employer = ""
        new.payPeriodAnchorDate = today
        _draft = State(initialValue: job ?? new)
    }

    var body: some View {
        Form {
            Section("Job") {
                TextField("Job name", text: TextLimit.binding($draft.name, maxUTF16: 80)).accessibilityIdentifier("jobName")
                TextField("Employer", text: TextLimit.binding($draft.employer, maxUTF16: 80)).accessibilityIdentifier("employer")
                TextField("Facility", text: TextLimit.binding($draft.facility, maxUTF16: 80))
                TextField("Role", text: TextLimit.binding($draft.role, maxUTF16: 80))
                if existing { Toggle("Archive for new shifts", isOn: Binding(get: { draft.archived == true }, set: { draft.archived = $0 })) }
            }
            Section("Hourly rate history") {
                ForEach(draft.rateHistory.indices, id: \.self) { i in
                    VStack(alignment: .leading) {
                        MoneyField(label: "Hourly rate", text: $draft.rateHistory[i].baseRate, identifier: "baseRate\(i)")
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
            Section {
                ForEach(draft.payRules.indices, id: \.self) { i in
                    NavigationLink(draft.payRules[i].name.isEmpty ? "New pay rule" : draft.payRules[i].name) {
                        PayRuleForm(rule: $draft.payRules[i])
                    }
                }.onDelete { draft.payRules.remove(atOffsets: $0) }
                Menu {
                    ForEach(DifferentialPreset.all, id: \.id) { preset in
                        Button(preset.title) {
                            draft.payRules.append(preset.rule(id: UUID().uuidString, effectiveDate: min("2020-01-01", PayrollDates.today())))
                        }
                    }
                    Button("Custom rule") {
                        var rule = PayRule(id: UUID().uuidString, name: "", kind: "tag_hourly")
                        rule.effectiveDate = min("2020-01-01", PayrollDates.today())
                        draft.payRules.append(rule)
                    }
                } label: {
                    Text("Add differential or pay rule")
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                }.disabled(draft.payRules.count >= 60).accessibilityIdentifier("addDifferential")
            } header: {
                Text("Differentials and pay rules")
            } footer: {
                Text("Pick a named differential, then tap it to enter the amount. Swipe left on a rule to remove it.")
            }
            if let error { Text(error).foregroundStyle(.red).accessibilityLabel("Error: \(error)") }
        }.scrollDismissesKeyboard(.interactively)
        .navigationTitle(existing ? "Edit job" : "Add job")
        .petalChrome()
        .alert("Can’t save this job yet", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK") { error = nil }
        } message: { Text(error ?? "") }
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
        if !existing && book.ledger.jobs.count >= 50 { error = "You can save up to 50 jobs."; return }
        draft.name = draft.name.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.employer = draft.employer.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.facility = draft.facility.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.role = draft.role.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.employmentType = draft.employmentType.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !draft.name.isEmpty, !draft.employer.isEmpty else { error = "Enter a job name and employer."; return }
        guard draft.name.utf16.count <= 80, draft.employer.utf16.count <= 80,
              draft.facility.utf16.count <= 80, draft.role.utf16.count <= 80,
              draft.employmentType.utf16.count <= 40 else {
            error = "Keep job, employer, facility, and role names to 80 characters or fewer."; return
        }
        for i in draft.rateHistory.indices { draft.rateHistory[i].baseRate = MoneyText.canonical(draft.rateHistory[i].baseRate) }
        for i in draft.payRules.indices {
            draft.payRules[i].name = draft.payRules[i].name.trimmingCharacters(in: .whitespacesAndNewlines)
            if let tag = draft.payRules[i].tagKey {
                let trimmed = tag.trimmingCharacters(in: .whitespacesAndNewlines)
                draft.payRules[i].tagKey = trimmed.isEmpty ? nil : trimmed
            }
            if let mult = draft.payRules[i].multiplier {
                draft.payRules[i].multiplier = mult.trimmingCharacters(in: .whitespacesAndNewlines)
            }
            draft.payRules[i].ratePerHour = draft.payRules[i].ratePerHour.map(MoneyText.canonical)
            draft.payRules[i].flatAmount = draft.payRules[i].flatAmount.map(MoneyText.canonical)
            if let group = draft.payRules[i].exclusionGroup {
                let trimmed = group.trimmingCharacters(in: .whitespacesAndNewlines)
                draft.payRules[i].exclusionGroup = trimmed.isEmpty ? nil : trimmed
            }
            if let note = draft.payRules[i].sourceNote {
                let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
                draft.payRules[i].sourceNote = trimmed.isEmpty ? nil : trimmed
            }
        }
        if let conflict = PayEngine.poolConflict(jobs: book.ledger.jobs, for: draft) { error = conflict; return }
        guard !draft.rateHistory.isEmpty, draft.rateHistory.count <= 50,
              draft.rateHistory.allSatisfy({ PayCalendar.isPayrollDate($0.effectiveDate) && PayMoney.cents($0.baseRate) != nil }),
              Set(draft.rateHistory.map(\.effectiveDate)).count == draft.rateHistory.count else {
            error = "Enter each hourly rate as a dollar amount, like 42.50, and give each rate a different effective date."; return
        }
        guard draft.payRules.count <= 60 else { error = "Add at most 60 pay rules to a job."; return }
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
    private func string(_ key: WritableKeyPath<PayRule,String?>, maxUTF16: Int? = nil) -> Binding<String> {
        Binding(get: { rule[keyPath: key] ?? "" }, set: { raw in
            let value = maxUTF16.map { TextLimit.clamp(raw, maxUTF16: $0) } ?? raw
            rule[keyPath: key] = value.isEmpty ? nil : value
        })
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
            TextField("Rule name", text: TextLimit.binding($rule.name, maxUTF16: 80))
            Picker("Applies to", selection: Binding(get: { rule.kind }, set: { kind in
                var changed = rule; RuleEntry.changeKind(&changed, to: kind); rule = changed
            })) {
                Text("Extra $/hour on shifts I mark").tag("tag_hourly"); Text("Pay multiplier on shifts I mark").tag("tag_multiplier")
                Text("Extra pay during set hours or days").tag("time_window"); Text("Holiday dates").tag("holiday_date")
                Text("Flat $ bonus on shifts I mark").tag("flat_shift")
            }
            if RuleEntry.requiresTag(rule.kind) {
                TextField("Shift marker, e.g. charge", text: string(\.tagKey, maxUTF16: 60)).textInputAutocapitalization(.never)
                Text("When you log a shift, add the “\(rule.name.isEmpty ? (rule.tagKey ?? "marker") : rule.name)” marker to apply this pay.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            if ["time_window","holiday_date"].contains(rule.kind) {
                Picker("Premium amount type", selection: Binding(get: { rule.multiplier != nil }, set: { multiple in
                    rule.multiplier = multiple ? "" : nil; rule.ratePerHour = nil
                })) {
                    Text("Dollars per hour").tag(false); Text("Total multiplier").tag(true)
                }
            }
            if rule.kind == "flat_shift" {
                MoneyField(label: "Bonus per shift", text: string(\.flatAmount))
            } else if rule.kind == "tag_multiplier" || (["time_window","holiday_date"].contains(rule.kind) && rule.multiplier != nil) {
                TextField("Total multiplier, e.g. 1.5", text: Binding(get: { rule.multiplier ?? "" }, set: { rule.multiplier = $0 }))
                    .keyboardType(.decimalPad)
            } else {
                MoneyField(label: "Extra per hour", text: string(\.ratePerHour), identifier: "ruleRate")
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
                TextField("Dates YYYY-MM-DD, separated by commas", text: Binding(get: { (rule.holidayDates ?? []).joined(separator: ",") }, set: { raw in
                    if raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        rule.holidayDates = nil
                    } else {
                        rule.holidayDates = raw.split(separator: ",", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
                    }
                })).textInputAutocapitalization(.never)
            }
            Toggle("Include in regular overtime rate", isOn: $rule.includeInRegularRate)
            Picker("Stacking", selection: $rule.stacking) {
                Text("Add together").tag("stack"); Text("Highest in group").tag("replace_lower_in_group")
            }
            if rule.stacking == "replace_lower_in_group" { TextField("Exclusion group", text: string(\.exclusionGroup, maxUTF16: 60)) }
            TextField("Employer policy or source", text: string(\.sourceNote, maxUTF16: 200))
            Toggle("Effective from a specific date", isOn: Binding(get: { rule.effectiveDate != nil }, set: { rule.effectiveDate = $0 ? PayrollDates.today() : nil }))
            if rule.effectiveDate != nil {
                Display.datePicker("Rule effective date", value: Binding(get: { rule.effectiveDate ?? PayrollDates.today() }, set: { rule.effectiveDate = $0 }))
            }
        }.navigationTitle(rule.name.isEmpty ? "Pay rule" : rule.name)
        .petalChrome()
    }
}
