import type { GapCategory } from "./types.js";

export interface GapInfo {
  label: string;
  meaning: string;
  processFix: string;
}

/** Human-readable meaning and the process change each gap calls for. */
export const TAXONOMY: Record<GapCategory, GapInfo> = {
  NO_TEST: {
    label: "No test",
    meaning: "No automated test exercises the code path that failed.",
    processFix: "Require a test for every changed source module in review; track untested modules touched per sprint.",
  },
  WEAK_ASSERTION: {
    label: "Weak assertion",
    meaning: "Tests run the code but do not assert the behaviour that broke.",
    processFix: "Review assertions, not just coverage. Add mutation testing on the module to expose assertion-free tests.",
  },
  MISSING_EDGE_CASE: {
    label: "Missing edge case",
    meaning: "Happy path is tested; the boundary, empty, null or overflow case is not.",
    processFix: "Add boundary-value and property-based tests for inputs that cross limits.",
  },
  QUARANTINED_TEST: {
    label: "Quarantined test",
    meaning: "A test that would have caught it exists but is skipped or disabled.",
    processFix: "Give every skipped test an owner and an expiry date; fail CI when it expires.",
  },
  ENV_CONFIG_GAP: {
    label: "Environment or config gap",
    meaning: "Behaviour depends on configuration, flags or infrastructure that test environments do not mirror.",
    processFix: "Diff prod and test config in CI; add config-contract tests for flags and env vars.",
  },
  INTEGRATION_GAP: {
    label: "Integration gap",
    meaning: "Units pass alone; the contract between services, APIs or the database broke.",
    processFix: "Add consumer-driven contract tests or an integration test across the boundary.",
  },
  TEST_DATA_GAP: {
    label: "Test data gap",
    meaning: "Test fixtures do not represent the real-world data that triggered the bug.",
    processFix: "Seed fixtures from anonymised production samples; add the triggering record as a fixture.",
  },
  NON_FUNCTIONAL_GAP: {
    label: "Non-functional gap",
    meaning: "Performance, concurrency, security or accessibility behaviour was never tested.",
    processFix: "Add a targeted load, race, security or a11y check to the pipeline for this area.",
  },
  REQUIREMENT_GAP: {
    label: "Requirement gap",
    meaning: "The expected behaviour was never specified, so nobody knew to test it.",
    processFix: "Add the missing acceptance criterion to the story template and review it with QA before build.",
  },
};
