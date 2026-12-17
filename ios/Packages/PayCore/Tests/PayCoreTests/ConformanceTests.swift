import Foundation
import XCTest
@testable import PayCore

private struct ConformanceSuite: Decodable {
    let engineVectors: [EngineVector]
}

private struct EngineVector: Decodable {
    let id: String
    let finding: String
    let from: String
    let through: String
    let jobs: [PayJob]
    let shifts: [PayShift]
    let expected: ExpectedOutcome
}

private struct ExpectedOutcome: Decodable {
    let grossCents: Int64
    let isComplete: Bool
    let perJobCents: [String: Int64]
    let issueKind: String?
}

final class ConformanceTests: XCTestCase {
    private static func vectorsURL() -> URL {
        // ios/Packages/PayCore/Tests/PayCoreTests/ConformanceTests.swift -> repo root
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("conformance")
            .appendingPathComponent("vectors.json")
    }

    func testSharedEngineConformanceVectors() throws {
        let data = try Data(contentsOf: Self.vectorsURL())
        let suite = try JSONDecoder().decode(ConformanceSuite.self, from: data)
        XCTAssertGreaterThanOrEqual(suite.engineVectors.count, 18)

        for vector in suite.engineVectors {
            let result = PayEngine.estimate(
                jobs: vector.jobs,
                shifts: vector.shifts,
                from: vector.from,
                through: vector.through
            )
            XCTAssertEqual(
                result.grossCents,
                vector.expected.grossCents,
                "[\(vector.finding)] \(vector.id) gross mismatch (issues=\(result.issues))"
            )
            XCTAssertEqual(
                result.isComplete,
                vector.expected.isComplete,
                "[\(vector.finding)] \(vector.id) completeness mismatch (issues=\(result.issues))"
            )
            for (jobId, expectedCents) in vector.expected.perJobCents {
                XCTAssertEqual(
                    result.perJobCents[jobId] ?? 0,
                    expectedCents,
                    "[\(vector.finding)] \(vector.id) perJobCents[\(jobId)] mismatch"
                )
            }
            for (jobId, actualCents) in result.perJobCents where vector.expected.perJobCents[jobId] == nil {
                XCTAssertEqual(actualCents, 0, "[\(vector.finding)] \(vector.id) unexpected job \(jobId)")
            }
            if vector.expected.issueKind == "break" {
                XCTAssertTrue(
                    result.issues.contains { $0.contains("Break time needed") },
                    "[\(vector.finding)] \(vector.id) expected Break time needed, got \(result.issues)"
                )
            } else if vector.expected.issueKind == "tag" {
                XCTAssertTrue(
                    result.issues.contains { $0.contains("Tag time needed") },
                    "[\(vector.finding)] \(vector.id) expected Tag time needed, got \(result.issues)"
                )
            }
        }
    }
}
