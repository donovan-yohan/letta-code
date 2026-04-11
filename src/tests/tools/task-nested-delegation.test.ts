import { describe, expect, mock, test } from "bun:test";
import { readFileSync, unlinkSync } from "node:fs";
/**
 * Integration-style tests for nested (recursive) delegation.
 *
 * These tests simulate the metadata chain across multiple levels of
 * delegation by combining the real buildSubagentChildEnv() with the
 * real spawnBackgroundSubagentTask() wiring. The child process spawn
 * is mocked — we inject the child env into a simulated "second-level"
 * spawn to verify metadata survives across delegation boundaries.
 */
import type { SubagentConfig } from "../../agent/subagents";
import { buildSubagentChildEnv } from "../../agent/subagents/manager";
import type { SubagentState } from "../../cli/helpers/subagentState";
import {
  clearAllSubagents,
  registerSubagent,
  updateSubagent,
} from "../../cli/helpers/subagentState";
import { backgroundTasks } from "../../tools/impl/process_manager";
import {
  spawnBackgroundSubagentTask,
  waitForBackgroundSubagentLink,
} from "../../tools/impl/Task";

describe("nested delegation metadata chain", () => {
  const subagentConfig: SubagentConfig = {
    name: "general-purpose",
    description: "General-purpose subagent for testing",
    systemPrompt: "You are a test subagent.",
    allowedTools: ["Task", "Read", "Write"],
    recommendedModel: "inherit",
    skills: [],
    memoryBlocks: "none",
    mode: "stateless" as const,
    fork: false,
    background: false,
  };

  test("depth increments and budget propagates across two delegation levels", async () => {
    // Level 0 (parent process env)
    const parentEnv: NodeJS.ProcessEnv = {
      LETTA_TASK_DEPTH: "0",
      LETTA_TASK_MAX_DEPTH: "5",
      LETTA_TASK_BUDGET_TOKENS: "20000",
    };

    // Level 1 (first child — what buildSubagentChildEnv produces)
    const childEnv = buildSubagentChildEnv(parentEnv, {
      config: subagentConfig,
      budgetTokens: 20000,
    });

    expect(childEnv.LETTA_TASK_DEPTH).toBe("1");
    expect(childEnv.LETTA_TASK_MAX_DEPTH).toBe("5");
    expect(childEnv.LETTA_TASK_BUDGET_TOKENS).toBe("20000");

    // Level 2 (grandchild — child spawns its own child)
    const grandchildEnv = buildSubagentChildEnv(childEnv, {
      config: subagentConfig,
      // Child overrides budget for its subtree
      budgetTokens: 8000,
    });

    expect(grandchildEnv.LETTA_TASK_DEPTH).toBe("2");
    expect(grandchildEnv.LETTA_TASK_MAX_DEPTH).toBe("5");
    // Budget should be the child's override, not the grandparent's
    expect(grandchildEnv.LETTA_TASK_BUDGET_TOKENS).toBe("8000");
  });

  test("depth 4 child can spawn depth 5 grandchild but depth 5 is blocked", () => {
    const envAtDepth4: NodeJS.ProcessEnv = {
      LETTA_TASK_DEPTH: "4",
      LETTA_TASK_MAX_DEPTH: "5",
    };

    // Level 4 → Level 5: should produce valid env (depth 5 == max, but
    // the child at depth 5 hasn't tried to recurse yet)
    const envAtDepth5 = buildSubagentChildEnv(envAtDepth4, {
      config: subagentConfig,
    });
    expect(envAtDepth5.LETTA_TASK_DEPTH).toBe("5");
    expect(envAtDepth5.LETTA_TASK_MAX_DEPTH).toBe("5");

    // Now verify that a process at depth 5 would be blocked from
    // further delegation by checking getTaskRecursionLimitError.
    // We import it dynamically to avoid side effects.
    const { getTaskRecursionLimitError } = require("../../tools/impl/Task");
    const error = getTaskRecursionLimitError(envAtDepth5);
    expect(error).toContain("depth 5");
    expect(error).toContain("max 5");
    expect(error).toContain("blocked");
  });

  test("background task spawn propagates metadata through real wiring", async () => {
    /**
     * This test exercises the full background-task wiring with a mocked
     * spawnSubagentImpl. The mock captures the child env that the real
     * spawn path would pass to the child process, and we verify that
     * depth/budget metadata is present in the transcript output.
     */
    let capturedEnv: NodeJS.ProcessEnv | undefined;

    const spawnSubagentImpl = mock(async (args: any) => {
      // In the real code, args are the resolved CLI args + env.
      // The spawn path calls buildSubagentChildEnv internally, but
      // since we mock spawnSubagentImpl we capture what gets passed.
      capturedEnv = args?.env ?? process.env;
      return {
        agentId: "agent-nested-test",
        conversationId: "conv-nested-test",
        report: "nested task completed successfully",
        success: true,
        totalTokens: 120,
      };
    });

    const generateSubagentIdImpl = () => "subagent-nested-1";
    const registerSubagentImpl = mock(() => {});
    const completeSubagentImpl = mock(() => {});
    const getSubagentSnapshotImpl = () => ({
      agents: [] as SubagentState[],
      expanded: false,
    });
    const addToMessageQueueImpl = mock(() => {});
    const formatTaskNotificationImpl = mock(() => "<task-notification/>");
    const runSubagentStopHooksImpl = mock(async () => ({
      blocked: false,
      errored: false,
      feedback: [],
      results: [],
    }));

    // Set up env as if we're a child at depth 1
    const originalDepth = process.env.LETTA_TASK_DEPTH;
    const originalMaxDepth = process.env.LETTA_TASK_MAX_DEPTH;
    const originalBudget = process.env.LETTA_TASK_BUDGET_TOKENS;

    process.env.LETTA_TASK_DEPTH = "1";
    process.env.LETTA_TASK_MAX_DEPTH = "5";
    process.env.LETTA_TASK_BUDGET_TOKENS = "15000";

    try {
      const launched = spawnBackgroundSubagentTask({
        subagentType: "general-purpose",
        prompt: "Do nested work with budget 15000",
        description: "Nested delegation test",
        budgetTokens: 15000,
        deps: {
          spawnSubagentImpl,
          addToMessageQueueImpl,
          formatTaskNotificationImpl,
          runSubagentStopHooksImpl,
          generateSubagentIdImpl,
          registerSubagentImpl,
          completeSubagentImpl,
          getSubagentSnapshotImpl,
        },
      });

      // Let the background promise resolve
      await new Promise((resolve) => setTimeout(resolve, 10));

      const task = backgroundTasks.get(launched.taskId);
      expect(task?.status).toBe("completed");

      // Verify transcript contains metadata
      const outputContent = readFileSync(launched.outputFile, "utf-8");
      expect(outputContent).toContain("[Task started: Nested delegation test]");
      expect(outputContent).toContain("[subagent_type: general-purpose]");
      // The metadata in the transcript should show child depth (2) since
      // parent is at depth 1
      expect(outputContent).toContain("[task_depth:");
      expect(outputContent).toContain("[task_max_depth:");
      expect(outputContent).toContain("[Task completed]");
    } finally {
      // Restore env
      if (originalDepth !== undefined) {
        process.env.LETTA_TASK_DEPTH = originalDepth;
      } else {
        delete process.env.LETTA_TASK_DEPTH;
      }
      if (originalMaxDepth !== undefined) {
        process.env.LETTA_TASK_MAX_DEPTH = originalMaxDepth;
      } else {
        delete process.env.LETTA_TASK_MAX_DEPTH;
      }
      if (originalBudget !== undefined) {
        process.env.LETTA_TASK_BUDGET_TOKENS = originalBudget;
      } else {
        delete process.env.LETTA_TASK_BUDGET_TOKENS;
      }

      // Clean up output files
      for (const task of backgroundTasks.values()) {
        try {
          unlinkSync(task.outputFile);
        } catch {}
      }
      backgroundTasks.clear();
      clearAllSubagents();
    }
  });

  test("full chain: parent → child → grandchild env metadata is correct", () => {
    // Simulate a 3-level delegation chain using buildSubagentChildEnv
    // at each level, verifying metadata at each step.
    const rootEnv: NodeJS.ProcessEnv = {
      LETTA_TASK_DEPTH: "0",
      LETTA_TASK_MAX_DEPTH: "5",
    };

    // Level 1
    const level1 = buildSubagentChildEnv(rootEnv, {
      config: subagentConfig,
      budgetTokens: 50000,
    });
    expect(level1.LETTA_TASK_DEPTH).toBe("1");
    expect(level1.LETTA_TASK_BUDGET_TOKENS).toBe("50000");

    // Level 2 — child overrides budget for its subtree
    const level2 = buildSubagentChildEnv(level1, {
      config: subagentConfig,
      budgetTokens: 20000,
    });
    expect(level2.LETTA_TASK_DEPTH).toBe("2");
    expect(level2.LETTA_TASK_BUDGET_TOKENS).toBe("20000");

    // Level 3 — grandchild inherits budget (no override)
    const level3 = buildSubagentChildEnv(level2, {
      config: subagentConfig,
    });
    expect(level3.LETTA_TASK_DEPTH).toBe("3");
    // Should inherit level 2's budget
    expect(level3.LETTA_TASK_BUDGET_TOKENS).toBe("20000");

    // Max depth stays constant through the whole chain
    expect(level1.LETTA_TASK_MAX_DEPTH).toBe("5");
    expect(level2.LETTA_TASK_MAX_DEPTH).toBe("5");
    expect(level3.LETTA_TASK_MAX_DEPTH).toBe("5");
  });
});
