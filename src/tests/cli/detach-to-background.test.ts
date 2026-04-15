import { afterEach, describe, expect, test } from "bun:test";
import {
  clearDetachToBackgroundStateForTests,
  hasForegroundBashDetachHandler,
  registerForegroundBashDetachHandler,
  registerForegroundTaskDetachHandler,
  requestForegroundBashDetach,
  requestForegroundTaskDetach,
} from "../../cli/helpers/detachToBackground";

describe("detachToBackground registry", () => {
  afterEach(() => {
    clearDetachToBackgroundStateForTests();
  });

  test("routes foreground task detachment by subagent id", () => {
    const unregister = registerForegroundTaskDetachHandler(
      "subagent-1",
      () => ({
        taskId: "task_1",
        outputFile: "/tmp/task_1.txt",
      }),
    );

    expect(requestForegroundTaskDetach("subagent-1")).toEqual({
      taskId: "task_1",
      outputFile: "/tmp/task_1.txt",
    });

    unregister();
    expect(requestForegroundTaskDetach("subagent-1")).toBeNull();
  });

  test("tracks a single foreground bash detach handler", () => {
    expect(hasForegroundBashDetachHandler()).toBe(false);

    const unregister = registerForegroundBashDetachHandler(() => ({
      taskId: "bash_1",
      outputFile: "/tmp/bash_1.txt",
    }));

    expect(hasForegroundBashDetachHandler()).toBe(true);
    expect(requestForegroundBashDetach()).toEqual({
      taskId: "bash_1",
      outputFile: "/tmp/bash_1.txt",
    });

    unregister();
    expect(hasForegroundBashDetachHandler()).toBe(false);
    expect(requestForegroundBashDetach()).toBeNull();
  });
});
