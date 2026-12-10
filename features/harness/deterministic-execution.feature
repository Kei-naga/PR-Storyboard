Feature: Deterministic test harness execution
  Acceptance scenarios run offline with isolated, reproducible time and identifiers.

  Rule: Each scenario starts with a deterministic clock and identifier sequence

    Scenario: Time and identifiers are reproducible within a scenario
      Given a fresh test environment fixed at "2026-06-01T09:00:00.000Z"
      When two identifiers are generated and one minute elapses
      Then the generated identifiers are "id-1" and "id-2"
      And the current timestamp is "2026-06-01T09:01:00.000Z"

    Scenario: State does not leak between scenarios
      Given a fresh test environment fixed at "2026-06-01T09:00:00.000Z"
      When one identifier is generated
      Then the generated identifier is "id-1"
