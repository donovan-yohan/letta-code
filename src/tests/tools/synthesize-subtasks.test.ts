import { describe, expect, test } from "bun:test";
import { synthesize_subtasks } from "../../tools/impl/SynthesizeSubtasks";
import { TestDirectory } from "../helpers/testFs";

describe("SynthesizeSubtasks", () => {
  let testDir: TestDirectory;

  test("returns error when output_files is empty", async () => {
    const result = await synthesize_subtasks({ output_files: [] });
    expect(result).toContain("Error");
  });

  test("handles missing output files gracefully", async () => {
    testDir = new TestDirectory();
    const result = await synthesize_subtasks({
      output_files: ["/nonexistent/path/output.log"],
    });
    expect(result).toContain("not found");
    testDir.cleanup();
  });

  test("parses transcript with owned_files metadata", async () => {
    testDir = new TestDirectory();
    const transcript = `subagent_type=general-purpose subagent_id=sub-123 subagent_status=success owned_files=/src/a.ts,/src/b.ts

Task completed successfully.
[Task completed]
`;
    const filePath = testDir.createFile("task1.log", transcript);
    const result = await synthesize_subtasks({ output_files: [filePath] });
    expect(result).toContain("general-purpose");
    expect(result).toContain("sub-123");
    expect(result).toContain("success");
    testDir.cleanup();
  });

  test("parses transcript with acceptance_criteria metadata", async () => {
    testDir = new TestDirectory();
    const transcript = `subagent_type=general-purpose subagent_id=sub-456 subagent_status=success acceptance_criteria=["All tests pass","No lint errors"]

Task completed successfully.
[Task completed]
`;
    const filePath = testDir.createFile("task2.log", transcript);
    const result = await synthesize_subtasks({ output_files: [filePath] });
    expect(result).toContain("All tests pass");
    expect(result).toContain("No lint errors");
    expect(result).toContain("Acceptance Criteria");
    testDir.cleanup();
  });

  test("detects overlapping file edits between transcripts", async () => {
    testDir = new TestDirectory();
    const transcript1 = `subagent_type=general-purpose subagent_id=sub-aaa subagent_status=success owned_files=/src/api.ts

Modified /src/api.ts
[Task completed]
`;
    const transcript2 = `subagent_type=general-purpose subagent_id=sub-bbb subagent_status=success owned_files=/src/api.ts,/src/utils.ts

Modified /src/api.ts and /src/utils.ts
[Task completed]
`;
    const file1 = testDir.createFile("task_a.log", transcript1);
    const file2 = testDir.createFile("task_b.log", transcript2);
    const result = await synthesize_subtasks({ output_files: [file1, file2] });
    expect(result).toContain("Conflict");
    expect(result).toContain("/src/api.ts");
    testDir.cleanup();
  });

  test("reports summary statistics", async () => {
    testDir = new TestDirectory();
    const transcript = `subagent_type=general-purpose subagent_id=sub-789 subagent_status=success

Task done.
[Task completed]
`;
    const filePath = testDir.createFile("task3.log", transcript);
    const result = await synthesize_subtasks({ output_files: [filePath] });
    expect(result).toContain("Total sub-sessions analyzed:** 1");
    testDir.cleanup();
  });
});
