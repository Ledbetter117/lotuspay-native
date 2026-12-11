import XCTest

final class OfflineEntryTests: XCTestCase {
    private func launch(_ fixture: String? = nil) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["LOTUSPAY_UI_TEST_STORE"] = UUID().uuidString
        if let fixture { app.launchEnvironment["LOTUSPAY_UI_TEST_FIXTURE"] = fixture }
        app.launch()
        return app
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
    }

    func testFilesBackupRestoresAnActualPaycheckAndUndoRestoresThePreImportLedger() throws {
        let app = launch("shift")
        let tabs = app.tabBars.buttons
        tabs["Check My Pay"].tap()
        app.buttons["Add paycheck"].tap()
        let amount = app.textFields["Actual dollars"]
        amount.tap()
        amount.typeText("2100.00")
        app.buttons["Save paycheck"].tap()
        let recorded = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "2100.00")).firstMatch
        XCTAssertTrue(recorded.waitForExistence(timeout: 8))

        tabs["Profile"].tap()
        app.buttons["Export full backup"].tap()
        let filename = "LotusPay-UI-" + UUID().uuidString
        let nameField = app.textFields.firstMatch
        XCTAssertTrue(nameField.waitForExistence(timeout: 8))
        nameField.tap()
        let oldName = try XCTUnwrap(nameField.value as? String)
        nameField.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: oldName.count) + filename)
        app.buttons["Save"].tap()
        XCTAssertTrue(tabs["Check My Pay"].waitForExistence(timeout: 8))

        tabs["Check My Pay"].tap()
        recorded.tap()
        app.buttons["Delete paycheck"].tap()
        app.buttons["confirmDeletePaycheck"].tap()
        let empty = app.staticTexts["Enter the amount on your pay stub to compare it with the same job and pay period."]
        XCTAssertTrue(empty.waitForExistence(timeout: 8))

        tabs["Profile"].tap()
        app.buttons["Import backup from Files"].tap()
        let file = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", filename)).firstMatch
        if !file.waitForExistence(timeout: 3) {
            let recents = app.buttons["Recents"]
            if recents.exists { recents.tap() }
        }
        XCTAssertTrue(file.waitForExistence(timeout: 8))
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
        app.buttons["Undo last import"].tap()
        app.buttons["Restore previous records"].tap()
        XCTAssertTrue(app.alerts.staticTexts["Previous records restored."].waitForExistence(timeout: 8))
        app.alerts.buttons["OK"].tap()
        tabs["Check My Pay"].tap()
        XCTAssertTrue(empty.waitForExistence(timeout: 8))
    }
}
