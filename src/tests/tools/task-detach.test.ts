import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { existsSync, unlinkSync } from "node:fs";

const spawnSubagentMock = mock(
  (() => new Promise(() => {})) as (...args: unknown[]) => Promise<unknown>,
);
const runSubagentStopHooksMock = mock(async () => ({
  blocked: false,
  errored: false,
  feedback: [],
  results: [],
}));

mock.module("../../agent/subagents", () => ({
  clearSubagentConfigCache: () => {},
  discoverSubagents: async () => ({ subagents: [], errors: [] }),
  getAllSubagentConfigs: async () => ({
    explore: {
      fork: false,
      background: false,
    },
  }),
}));

mock.module("../../agent/subagents/manager", () => ({
  getTaskBudgetFromEnv: () => undefined,
  getTaskDepthFromEnv: () => 0,
  getTaskMaxDepthFromEnv: () => 5,
  spawnSubagent: spawnSubagentMock,
}));

mock.module("../../agent/context", () => ({
  getConversationId: () => "default",
  getCurrentAgentId: () => "agent-parent",
}));

mock.module("../../agent/client", () => ({
  getClient: async () => ({ post: async () => ({ id: "forked-conv" }) }),
}));

mock.module("../../hooks", () => ({
  runSubagentStopHooks: runSubagentStopHooksMock,
}));

const { task } = await import("../../tools/impl/Task");
const { backgroundTasks } = await import("../../tools/impl/process_manager");
const { clearAllSubagents, getSubagents } = await import(
  "../../cli/helpers/subagentState"
);
const { requestForegroundTaskDetach } = await import(
  "../../cli/helpers/detachToBackground"
);

describe("foreground Task detachment", () => {
  beforeEach(() => {
    spawnSubagentMock.mockReset();
    runSubagentStopHooksMock.mockClear();
    clearAllSubagents();
    backgroundTasks.clear();
  });

  afterEach(() => {
    for (const taskState of backgroundTasks.values()) {
      if (existsSync(taskState.outputFile)) {
        unlinkSync(taskState.outputFile);
      }
    }
    clearAllSubagents();
    backgroundTasks.clear();
  });

  test("detaches a foreground task into background tracking and lets it finish", async () => {
    type MockSubagentResult = {
      agentId: string;
      conversationId: string;
      report: string;
      success: boolean;
      totalTokens: number;
    };

    let resolveSubagent: ((value: MockSubagentResult) => void) | null = null;

    spawnSubagentMock.mockImplementation(
      () =>
        new Promise<MockSubagentResult>((resolve) => {
          resolveSubagent = resolve;
        }),
    );

    const taskPromise = task({
      subagent_type: "explore",
      prompt: "Inspect the codebase",
      description: "Inspect the codebase",
      toolCallId: "tool-call-1",
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    const [subagent] = getSubagents();
    expect(subagent).toBeDefined();
    expect(subagent?.isBackground).not.toBe(true);
    if (!subagent) {
      throw new Error("Expected a foreground subagent to be registered");
    }

    const detach = requestForegroundTaskDetach(subagent.id);
    expect(detach).not.toBeNull();
    expect(detach?.taskId).toMatch(/^task_\d+$/);
    if (!detach) {
      throw new Error("Expected foreground detachment to return a task id");
    }
    expect(backgroundTasks.has(detach.taskId)).toBe(true);

    const detachedResult = await taskPromise;
    expect(detachedResult).toContain("Task detached to background");

    const detachedSubagent = getSubagents().find(
      (agent) => agent.id === subagent.id,
    );
    expect(detachedSubagent?.isBackground).toBe(true);

    if (!resolveSubagent) {
      throw new Error("Expected to capture the subagent resolver");
    }
    const resolveSubagentFn = resolveSubagent as (
      value: MockSubagentResult,
    ) => void;

    resolveSubagentFn({
      agentId: "agent-child",
      conversationId: "default",
      report: "finished exploring",
      success: true,
      totalTokens: 42,
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    const trackedTask = backgroundTasks.get(detach.taskId);
    expect(trackedTask?.status).toBe("completed");
    expect(runSubagentStopHooksMock).toHaveBeenCalledWith(
      "explore",
      subagent.id,
      true,
      undefined,
      "agent-child",
      "default",
    );
  });
});
