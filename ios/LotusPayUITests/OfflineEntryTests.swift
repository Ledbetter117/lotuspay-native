import XCTest

final class OfflineEntryTests: XCTestCase {
    private func launch(_ fixture: String? = nil) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["LOTUSPAY_UI_TEST_STORE"] = UUID().uuidString
        if let fixture { app.launchEnvironment["LOTUSPAY_UI_TEST_FIXTURE"] = fixture }
        app.launch()
        return app
    }

    private func checkSupportPreview(_ app: XCUIApplication, code: String) {
        let show = app.buttons["Support report"]
        if !show.isHittable { app.swipeDown() }
        XCTAssertTrue(show.waitForExistence(timeout: 8))
        show.tap()
        let preview = app.staticTexts["supportReportPreview"]
        XCTAssertTrue(preview.waitForExistence(timeout: 8))
        let version = #"[0-9]+(?:\.[0-9]+){0,2}(?:(?:d|a|b|fc)[0-9]+)?"#
        let pattern = #"\ALotusPay "# + version + #" \(build "# + version +
                      #"\)\niOS [0-9]+\.[0-9]+\.[0-9]+\nOperation code "# + NSRegularExpression.escapedPattern(for: code) + #"\z"#
        XCTAssertNotNil(preview.label.range(of: pattern, options: .regularExpression), preview.label)
        XCTAssertTrue(app.buttons["shareSupportReport"].isHittable)
        XCTAssertTrue(app.descendants(matching: .any)["supportBundleIdentifier"].exists)
        app.buttons["Done"].tap()
    }

    func testSupportReportFromProfileShowsOnlyPreviewedFieldsAndBackupFailure() {
        let app = launch("shift")
        let profile = app.tabBars.buttons["Profile"]
        XCTAssertTrue(profile.waitForExistence(timeout: 8))
        profile.tap()
        checkSupportPreview(app, code: "NONE")
        let undo = app.buttons["Undo last import"]
        if !undo.isHittable { app.swipeUp() }
        undo.tap()
        app.buttons["Restore previous records"].tap()
        let ok = app.alerts.buttons["OK"]
        XCTAssertTrue(ok.waitForExistence(timeout: 8))
        ok.tap()
        checkSupportPreview(app, code: "BACKUP_UNDO.NO_PREVIOUS_IMPORT")
        app.terminate()
        app.launch()
        XCTAssertTrue(profile.waitForExistence(timeout: 8))
        profile.tap()
        checkSupportPreview(app, code: "BACKUP_UNDO.NO_PREVIOUS_IMPORT")
    }

    func testSupportReportAvailableWhenStoreCannotOpen() {
        let app = launch("unavailable")
        XCTAssertTrue(app.buttons["Retry"].waitForExistence(timeout: 8))
        checkSupportPreview(app, code: "STORE_OPEN.DAMAGED_STORE")
        XCTAssertTrue(app.buttons["Retry"].isHittable)
    }

    func testNewUserCreatesJobLogsShiftAndRelaunches() {
        let app = launch()
        let firstJob = app.buttons["Add first job"]
        XCTAssertTrue(firstJob.waitForExistence(timeout: 10))
        firstJob.tap()
        let name = app.textFields["jobName"]
        name.tap(); name.typeText("Harbor")
        let employer = app.textFields["employer"]
        employer.tap(); employer.typeText("Harbor RN")
        let rate = app.textFields["baseRate0"]
        rate.tap(); rate.typeText("40.00")
        app.buttons["saveJob"].tap()
        let log = app.buttons["Log shift"]
        XCTAssertTrue(log.waitForExistence(timeout: 8))
        log.tap()
        app.buttons["saveShift"].tap()
        let amount = app.staticTexts["grossTotal"]
        let correct = NSPredicate(format: "label == %@", "$480.00")
        expectation(for: correct, evaluatedWith: amount)
        waitForExpectations(timeout: 10)
        app.terminate(); app.launch()
        expectation(for: correct, evaluatedWith: app.staticTexts["grossTotal"])
        waitForExpectations(timeout: 10)
    }

    func testEditRetainsIdentityAndGrossAfterRelaunch() {
        let app = launch("shift")
        let amount = app.staticTexts["grossTotal"]
        expectation(for: NSPredicate(format: "label == %@", "$320.00"), evaluatedWith: amount)
        waitForExpectations(timeout: 10)
        let shift = app.buttons["shift-eight-hours"]
        shift.tap()
        app.buttons["clockEntry"].tap()
        let endTime = app.textFields["end24h"]
        endTime.tap()
        let value = (endTime.value as? String) ?? "15:00"
        endTime.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: value.count) + "14:00")
        app.buttons["saveShift"].tap()
        let changed = NSPredicate(format: "label == %@", "$280.00")
        expectation(for: changed, evaluatedWith: amount)
        waitForExpectations(timeout: 10)
        app.terminate(); app.launch()
        expectation(for: changed, evaluatedWith: app.staticTexts["grossTotal"])
        waitForExpectations(timeout: 10)
        XCTAssertTrue(app.buttons["shift-eight-hours"].exists)
    }

    func testThemeAndFourNativeTabsSurviveRelaunch() {
        let app = launch()
        for label in ["Overview", "Jobs", "Check My Pay", "Profile"] {
            XCTAssertTrue(app.tabBars.buttons[label].waitForExistence(timeout: 8))
        }
        app.tabBars.buttons["Profile"].tap()
        app.buttons["Use Moonlit Lotus"].tap()
        app.terminate(); app.launch()
        app.tabBars.buttons["Profile"].tap()
        XCTAssertTrue(app.buttons["Use Lotus Dawn"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["Import backup from Files"].exists)
        let shareQR = app.buttons["shareLotusPayQRButton"]
        XCTAssertTrue(shareQR.waitForExistence(timeout: 8))
        shareQR.tap()
        XCTAssertTrue(app.descendants(matching: .any)["shareQRCodeImage"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["shareLotusPayLinkButton"].exists)
        shot(app, "share-qr-sheet")
        app.buttons["Done"].tap()
    }

    func testFilesBackupRestoresAnActualPaycheckAndUndoRestoresThePreImportLedger() throws {
        let app = launch("shift")
        let tabs = app.tabBars.buttons
        tabs["Check My Pay"].tap()
        app.buttons["Add paycheck"].tap()
        let amount = app.textFields["Actual amount in dollars"]
        amount.tap()
        amount.typeText("2100.00")
        app.buttons["Save paycheck"].tap()
        let recorded = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "$2,100.00")).firstMatch
        XCTAssertTrue(recorded.waitForExistence(timeout: 8))

        tabs["Profile"].tap()
        app.buttons["Export full backup"].tap()
        let filename = "LotusPay-UI-" + UUID().uuidString
        let nameField = app.textFields.firstMatch
        XCTAssertTrue(nameField.waitForExistence(timeout: 8))
        nameField.tap()
        let oldName = try XCTUnwrap(nameField.value as? String)
        nameField.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: oldName.count) + filename)
        let exportAction = app.buttons["Save"].exists ? app.buttons["Save"] : app.buttons["Move"]
        XCTAssertTrue(exportAction.waitForExistence(timeout: 8))
        exportAction.tap()
        XCTAssertTrue(tabs["Check My Pay"].waitForExistence(timeout: 15))

        tabs["Check My Pay"].tap()
        recorded.tap()
        app.buttons["Delete paycheck"].tap()
        // iOS 26.5 nests the dialog button inside a wrapper that carries the same identifier.
        app.buttons["confirmDeletePaycheck"].firstMatch.tap()
        let empty = app.staticTexts["Enter the amount on your pay stub to compare it with the same job and pay period."]
        XCTAssertTrue(empty.waitForExistence(timeout: 8))

        tabs["Profile"].tap()
        app.buttons["Import backup from Files"].tap()
        let file = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", filename)).firstMatch
        if !file.waitForExistence(timeout: 20) {
            // Recents depends on file indexing, which a simulator may not provide; open the device folder instead.
            let browse = app.buttons["Browse"]
            if browse.exists { browse.tap() }
            let onDevice = app.staticTexts["On My iPhone"]
            if onDevice.waitForExistence(timeout: 15) { onDevice.tap() }
            let folder = app.staticTexts["LotusPay"]
            if !file.waitForExistence(timeout: 10), folder.exists { folder.tap() }
        }
        XCTAssertTrue(file.waitForExistence(timeout: 30))
        file.tap()
        let replace = app.buttons["Replace with this backup"]
        if !replace.waitForExistence(timeout: 2), app.buttons["Open"].exists { app.buttons["Open"].tap() }
        XCTAssertTrue(replace.waitForExistence(timeout: 8))
        replace.tap()
        XCTAssertTrue(app.alerts.staticTexts["Backup imported."].waitForExistence(timeout: 8))
        app.alerts.buttons["OK"].tap()
        app.terminate(); app.launch()
        tabs["Check My Pay"].tap()
        XCTAssertTrue(recorded.waitForExistence(timeout: 8))
        tabs["Overview"].tap()
        XCTAssertTrue(app.staticTexts["grossTotal"].waitForExistence(timeout: 8))
        XCTAssertEqual(app.staticTexts["grossTotal"].label, "$320.00")

        tabs["Profile"].tap()
        let undoImport = app.buttons["Undo last import"]
        for _ in 0..<3 where !undoImport.isHittable { app.swipeUp() }
        undoImport.tap()
        app.buttons["Restore previous records"].tap()
        XCTAssertTrue(app.alerts.staticTexts["Previous records restored."].waitForExistence(timeout: 8))
        app.alerts.buttons["OK"].tap()
        tabs["Check My Pay"].tap()
        XCTAssertTrue(empty.waitForExistence(timeout: 8))
    }

    // MARK: Founder feedback round 1 (2026-12-12)

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testSampleJobsShowPayAndOneDeletesWithItsShift() {
        let app = launch()
        let samples = app.buttons["loadSamples"]
        XCTAssertTrue(samples.waitForExistence(timeout: 30))
        samples.tap()
        XCTAssertTrue(app.staticTexts["grossTotal"].waitForExistence(timeout: 30))
        shot(app, "samples-overview")
        app.tabBars.buttons["Jobs"].tap()
        let edJob = app.staticTexts["Sample ED RN \u{00B7} Days"]
        XCTAssertTrue(edJob.waitForExistence(timeout: 15))
        edJob.swipeLeft()
        app.buttons["Delete"].tap()
        let confirm = app.buttons["Delete job and its records"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 15))
        shot(app, "delete-confirmation")
        confirm.tap()
        XCTAssertTrue(edJob.waitForNonExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Sample ICU RN \u{00B7} Nights"].exists)
        app.terminate(); app.launch()
        app.tabBars.buttons["Jobs"].tap()
        XCTAssertTrue(app.staticTexts["Sample ICU RN \u{00B7} Nights"].waitForExistence(timeout: 30))
        XCTAssertFalse(edJob.exists)
    }

    func testDollarSignRateAndNightDifferentialSaveAsDollars() {
        let app = launch()
        let firstJob = app.buttons["Add first job"]
        XCTAssertTrue(firstJob.waitForExistence(timeout: 30))
        firstJob.tap()
        let name = app.textFields["jobName"]
        XCTAssertTrue(name.waitForExistence(timeout: 15))
        name.tap(); name.typeText("Harbor")
        let employer = app.textFields["employer"]
        employer.tap(); employer.typeText("Harbor RN")
        let rate = app.textFields["baseRate0"]
        rate.tap(); rate.typeText("$1,042.5")
        let add = app.buttons["addDifferential"]
        for _ in 0..<4 where !add.isHittable { app.swipeUp() }
        XCTAssertTrue(add.waitForExistence(timeout: 15))
        add.tap()
        let preset = app.buttons["Night shift differential"]
        if !preset.waitForExistence(timeout: 5) {
            for _ in 0..<2 where !add.isHittable { app.swipeUp() }
            add.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.5)).tap()
        }
        XCTAssertTrue(preset.waitForExistence(timeout: 15))
        preset.tap()
        let rule = app.buttons["Night shift differential"]
        for _ in 0..<4 where !rule.isHittable { app.swipeUp() }
        XCTAssertTrue(rule.waitForExistence(timeout: 15))
        rule.tap()
        let premium = app.textFields["ruleRate"]
        XCTAssertTrue(premium.waitForExistence(timeout: 15))
        premium.tap(); premium.typeText("$4")
        shot(app, "night-differential-form")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.buttons["saveJob"].tap()
        XCTAssertTrue(app.buttons["Log shift"].waitForExistence(timeout: 30))
        app.tabBars.buttons["Jobs"].tap()
        app.staticTexts["Harbor"].tap()
        let saved = app.textFields["baseRate0"]
        XCTAssertTrue(saved.waitForExistence(timeout: 15))
        XCTAssertEqual(saved.value as? String, "1042.50")
    }

    func testEveryThemeRecolorsTheScreens() {
        let app = launch("shift")
        XCTAssertTrue(app.staticTexts["grossTotal"].waitForExistence(timeout: 30))
        for (id, label) in [("lotus-dawn", "Lotus Dawn"), ("lavender-lotus", "Lavender Lotus"), ("jade-pond", "Jade Pond"), ("moonlit-lotus", "Moonlit Lotus")] {
            app.tabBars.buttons["Profile"].tap()
            let picker = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Theme'")).firstMatch
            XCTAssertTrue(picker.waitForExistence(timeout: 15))
            picker.tap()
            let option = app.buttons[label]
            XCTAssertTrue(option.waitForExistence(timeout: 15), label)
            option.tap()
            shot(app, "theme-\(id)-profile")
            app.tabBars.buttons["Overview"].tap()
            XCTAssertTrue(app.staticTexts["grossTotal"].waitForExistence(timeout: 30))
            shot(app, "theme-\(id)-overview")
        }
    }

    func testStressLedgerAtLimitsOpensReportsAndScrolls() {
        let started = Date()
        let app = launch("stress")
        let total = app.staticTexts["grossTotal"]
        XCTAssertTrue(total.waitForExistence(timeout: 180))
        let firstReport = Date().timeIntervalSince(started)
        shot(app, "stress-overview")
        let options = XCTMeasureOptions()
        options.iterationCount = 3
        measure(metrics: [XCTClockMetric(), XCTMemoryMetric(application: app), XCTCPUMetric(application: app)], options: options) {
            app.tabBars.buttons["Jobs"].tap()
            XCTAssertTrue(app.navigationBars["Jobs"].waitForExistence(timeout: 60))
            XCTAssertGreaterThan(app.cells.count, 0)
            app.swipeUp(); app.swipeUp()
            app.tabBars.buttons["Check My Pay"].tap()
            app.swipeUp(); app.swipeUp()
            app.tabBars.buttons["Overview"].tap()
            XCTAssertTrue(total.waitForExistence(timeout: 60))
            app.swipeUp(); app.swipeUp(); app.swipeDown(); app.swipeDown()
        }
        let note = XCTAttachment(string: String(format: "Launch to first report with 50 jobs, 5,000 shifts, 1,000 paychecks: %.1f s", firstReport))
        note.name = "stress-first-report-seconds"
        note.lifetime = .keepAlways
        add(note)
        XCTAssertLessThan(firstReport, 180)
    }
}
