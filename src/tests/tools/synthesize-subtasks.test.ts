import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { synthesize_subtasks } from "../../tools/impl/SynthesizeSubtasks";

function createTestDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "letta-synth-test-"));
  // Set LETTA_SCRATCHPAD so getBackgroundOutputDir() returns our test dir
  process.env.LETTA_SCRATCHPAD = dir;
  return dir;
}

function cleanupTestDir(dir: string) {
  delete process.env.LETTA_SCRATCHPAD;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }
}

function createTranscript(dir: string, name: string, content: string): string {
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, name);
  writeFileSync(filePath, content, "utf-8");
  return filePath;
}

describe("SynthesizeSubtasks", () => {
  let testDir: string | undefined;

  afterEach(() => {
    if (testDir) {
      cleanupTestDir(testDir);
      testDir = undefined;
    }
  });

  test("returns error when output_files is empty", async () => {
    const result = await synthesize_subtasks({ output_files: [] });
    expect(result).toContain("Error");
  });

  test("rejects paths outside background output directory", async () => {
    const result = await synthesize_subtasks({
      output_files: ["/nonexistent/path/output.log"],
    });
    expect(result).toContain("Invalid output file path");
  });

  test("handles missing output files gracefully", async () => {
    testDir = createTestDir();
    const result = await synthesize_subtasks({
      output_files: [join(testDir, "nonexistent.log")],
    });
    expect(result).toContain("not found");
  });

  test("parses transcript with owned_files metadata", async () => {
    testDir = createTestDir();
    const transcript = `subagent_type=general-purpose subagent_id=sub-123 subagent_status=success owned_files=/src/a.ts,/src/b.ts

Task completed successfully.
[Task completed]
`;
    const filePath = createTranscript(testDir, "task1.log", transcript);
    const result = await synthesize_subtasks({ output_files: [filePath] });
    expect(result).toContain("general-purpose");
    expect(result).toContain("sub-123");
    expect(result).toContain("success");
  });

  test("parses transcript with acceptance_criteria metadata", async () => {
    testDir = createTestDir();
    const transcript = `subagent_type=general-purpose subagent_id=sub-456 subagent_status=success acceptance_criteria=["All tests pass","No lint errors"]

Task completed successfully.
[Task completed]
`;
    const filePath = createTranscript(testDir, "task2.log", transcript);
    const result = await synthesize_subtasks({ output_files: [filePath] });
    expect(result).toContain("All tests pass");
    expect(result).toContain("No lint errors");
    expect(result).toContain("Acceptance Criteria");
  });

  test("detects overlapping file edits between transcripts", async () => {
    testDir = createTestDir();
    const transcript1 = `subagent_type=general-purpose subagent_id=sub-aaa subagent_status=success owned_files=/src/api.ts

Modified /src/api.ts
[Task completed]
`;
    const transcript2 = `subagent_type=general-purpose subagent_id=sub-bbb subagent_status=success owned_files=/src/api.ts,/src/utils.ts

Modified /src/api.ts and /src/utils.ts
[Task completed]
`;
    const file1 = createTranscript(testDir, "task_a.log", transcript1);
    const file2 = createTranscript(testDir, "task_b.log", transcript2);
    const result = await synthesize_subtasks({ output_files: [file1, file2] });
    expect(result).toContain("Conflict");
    expect(result).toContain("/src/api.ts");
  });

  test("reports summary statistics", async () => {
    testDir = createTestDir();
    const transcript = `subagent_type=general-purpose subagent_id=sub-789 subagent_status=success

Task done.
[Task completed]
`;
    const filePath = createTranscript(testDir, "task3.log", transcript);
    const result = await synthesize_subtasks({ output_files: [filePath] });
    expect(result).toContain("Total sub-sessions analyzed:** 1");
  });

  test("reports unparseable transcript with null metadata warning", async () => {
    testDir = createTestDir();
    const transcript = `This is not a valid transcript - no header line here.
Just some random output.
`;
    const filePath = createTranscript(testDir, "bad.log", transcript);
    const result = await synthesize_subtasks({ output_files: [filePath] });
    expect(result).toContain("Could not parse metadata");
    expect(result).toContain("Failed or unparseable");
  });
});
