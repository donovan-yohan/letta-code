/**
 * Task tool implementation
 *
 * Spawns specialized subagents to handle complex, multi-step tasks autonomously.
 * Supports both built-in subagent types and custom subagents defined in .letta/agents/.
 */

import { getClient } from "../../agent/client";
import { getConversationId, getCurrentAgentId } from "../../agent/context";
import {
  clearSubagentConfigCache,
  discoverSubagents,
  getAllSubagentConfigs,
} from "../../agent/subagents";
import {
  getTaskBudgetFromEnv,
  getTaskDepthFromEnv,
  getTaskMaxDepthFromEnv,
  spawnSubagent,
} from "../../agent/subagents/manager";
import { registerForegroundTaskDetachHandler } from "../../cli/helpers/detachToBackground.js";
import { addToMessageQueue } from "../../cli/helpers/messageQueueBridge.js";
import {
  completeSubagent,
  generateSubagentId,
  getSnapshot as getSubagentSnapshot,
  getSubagentToolCount,
  registerSubagent,
  updateSubagent,
} from "../../cli/helpers/subagentState.js";
import { formatTaskNotification } from "../../cli/helpers/taskNotifications.js";
import { runSubagentStopHooks } from "../../hooks";
import {
  appendToOutputFile,
  assertBackgroundTaskCapacity,
  type BackgroundTask,
  backgroundTasks,
  createBackgroundOutputFile,
  getNextTaskId,
  scheduleBackgroundTaskCleanup,
  setBackgroundTaskOutput,
} from "./process_manager.js";
import { LIMITS, truncateByChars } from "./truncation.js";
import { validateRequiredParams } from "./validation";

interface TaskArgs {
  command?: "run" | "refresh";
  subagent_type?: string;
  prompt?: string;
  description?: string;
  model?: string;
  agent_id?: string; // Deploy an existing agent instead of creating new
  conversation_id?: string; // Resume from an existing conversation
  run_in_background?: boolean; // Run the task in background
  max_turns?: number; // Maximum number of agentic turns
  budget_tokens?: number; // Advisory token budget for the spawned subtree
  owned_files?: string[]; // Files this subtask intends to modify (for integration synthesis)
  acceptance_criteria?: string[]; // Structured done criteria (for post-completion verification)
  toolCallId?: string; // Injected by executeTool for linking subagent to parent tool call
  signal?: AbortSignal; // Injected by executeTool for interruption handling
  parentScope?: { agentId: string; conversationId: string }; // Injected by executeTool for notification routing
}

// Valid subagent_types when deploying an existing agent
const VALID_DEPLOY_TYPES = new Set(["explore", "general-purpose"]);
const BACKGROUND_STARTUP_POLL_MS = 50;

type TaskRunResult = {
  agentId: string;
  conversationId?: string;
  report: string;
  success: boolean;
  error?: string;
  totalTokens?: number;
};

export interface SpawnBackgroundSubagentTaskArgs {
  subagentType: string;
  prompt: string;
  description: string;
  model?: string;
  toolCallId?: string;
  existingAgentId?: string;
  existingConversationId?: string;
  maxTurns?: number;
  budgetTokens?: number;
  forkedContext?: boolean;
  /** Parent conversation scope for routing notifications in listener mode. */
  parentScope?: { agentId: string; conversationId: string };
  /**
   * When true, skip injecting the completion notification into the primary
   * agent's message queue and hide from SubagentGroupDisplay.
   * Use `onComplete` to show a user-facing notification without leaking
   * into the agent's context.
   */
  silentCompletion?: boolean;
  /**
   * Emit a completion notification even when `silentCompletion` is true.
   * Useful when the parent should not stream subagent tokens but still wants
   * a normal task notification event.
   */
  emitCompletionNotification?: boolean;
  /**
   * Optional override for the completion notification summary.
   */
  completionSummary?:
    | string
    | ((result: {
        success: boolean;
        error?: string;
      }) => string | Promise<string>);
  /**
   * Called after the subagent finishes (success or failure).
   * Runs regardless of `silentCompletion` and is awaited before
   * completion notifications/hooks continue.
   */
  onComplete?: (result: {
    success: boolean;
    error?: string;
  }) => void | Promise<void>;
  /**
   * Optional dependency overrides for tests.
   * Production callers should not provide this.
   */
  deps?: Partial<SpawnBackgroundSubagentTaskDeps>;
  /** Decomposition metadata for integration synthesis. */
  decomposition?: { owned_files?: string[]; acceptance_criteria?: string[] };
}

export interface SpawnBackgroundSubagentTaskResult {
  taskId: string;
  outputFile: string;
  subagentId: string;
}

interface SpawnBackgroundSubagentTaskDeps {
  spawnSubagentImpl: typeof spawnSubagent;
  addToMessageQueueImpl: typeof addToMessageQueue;
  formatTaskNotificationImpl: typeof formatTaskNotification;
  runSubagentStopHooksImpl: typeof runSubagentStopHooks;
  generateSubagentIdImpl: typeof generateSubagentId;
  registerSubagentImpl: typeof registerSubagent;
  completeSubagentImpl: typeof completeSubagent;
  getSubagentSnapshotImpl: typeof getSubagentSnapshot;
}

interface ForegroundTaskDetachState {
  detachPromise: Promise<ForegroundTaskDetachResolution>;
  requestDetach: () => ForegroundTaskDetachResolution | null;
}

interface ForegroundTaskDetachResolution {
  taskId: string;
  outputFile: string;
}

async function resolveCompletionSummary(
  defaultSummary: string,
  completionSummary:
    | SpawnBackgroundSubagentTaskArgs["completionSummary"]
    | undefined,
  result: { success: boolean; error?: string },
): Promise<string> {
  if (!completionSummary) {
    return defaultSummary;
  }

  const resolved =
    typeof completionSummary === "function"
      ? await completionSummary(result)
      : completionSummary;

  const trimmed = resolved.trim();
  return trimmed.length > 0 ? trimmed : defaultSummary;
}

interface TaskExecutionMetadata {
  currentDepth: number;
  childDepth: number;
  maxDepth: number;
  budgetTokens?: number;
}

export function getTaskExecutionMetadata(
  argsBudgetTokens?: number,
  env: NodeJS.ProcessEnv = process.env,
): TaskExecutionMetadata {
  const currentDepth = getTaskDepthFromEnv(env);
  return {
    currentDepth,
    childDepth: currentDepth + 1,
    maxDepth: getTaskMaxDepthFromEnv(env),
    budgetTokens: argsBudgetTokens ?? getTaskBudgetFromEnv(env),
  };
}

export function getTaskRecursionLimitError(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const currentDepth = getTaskDepthFromEnv(env);
  const maxDepth = getTaskMaxDepthFromEnv(env);

  if (currentDepth < maxDepth) {
    return null;
  }

  return `Error: Task recursion limit reached at depth ${currentDepth} (max ${maxDepth}). Further delegation is blocked.`;
}

function formatTaskMetadataHeader(metadata: TaskExecutionMetadata): string[] {
  return [
    `task_depth=${metadata.childDepth}`,
    `task_max_depth=${metadata.maxDepth}`,
    metadata.budgetTokens !== undefined
      ? `task_budget_tokens=${metadata.budgetTokens}`
      : undefined,
  ].filter(Boolean) as string[];
}

function buildTaskResultHeader(
  subagentType: string,
  subagentId: string,
  result?: Pick<TaskRunResult, "agentId" | "conversationId">,
  status?: "success" | "error",
  metadata?: TaskExecutionMetadata,
  decomposition?: { owned_files?: string[]; acceptance_criteria?: string[] },
): string {
  return [
    `subagent_type=${subagentType}`,
    `subagent_id=${subagentId}`,
    status ? `subagent_status=${status}` : undefined,
    result?.agentId ? `agent_id=${result.agentId}` : undefined,
    result?.conversationId
      ? `conversation_id=${result.conversationId}`
      : undefined,
    ...formatTaskMetadataHeader(
      metadata ?? getTaskExecutionMetadata(undefined, process.env),
    ),
    ...(decomposition?.owned_files?.length
      ? [`owned_files=${decomposition.owned_files.join(",")}`]
      : []),
    ...(decomposition?.acceptance_criteria?.length
      ? [
          `acceptance_criteria=${JSON.stringify(decomposition.acceptance_criteria)}`,
        ]
      : []),
  ]
    .filter(Boolean)
    .join(" ");
}

function writeTaskTranscriptStart(
  outputFile: string,
  description: string,
  subagentType: string,
  metadata: TaskExecutionMetadata,
): void {
  appendToOutputFile(
    outputFile,
    `[Task started: ${description}]\n[subagent_type: ${subagentType}]\n[task_depth: ${metadata.childDepth}]\n[task_max_depth: ${metadata.maxDepth}]${metadata.budgetTokens !== undefined ? `\n[task_budget_tokens: ${metadata.budgetTokens}]` : ""}\n\n`,
  );
}

function writeTaskTranscriptResult(
  outputFile: string,
  result: TaskRunResult,
  header: string,
): void {
  if (result.success) {
    appendToOutputFile(
      outputFile,
      `${header}\n\n${result.report}\n\n[Task completed]\n`,
    );
    return;
  }

  appendToOutputFile(
    outputFile,
    `${header ? `${header}\n\n` : ""}[error] ${result.error || "Subagent execution failed"}\n\n[Task failed]\n`,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createForegroundTaskDetachState(
  bgTask: BackgroundTask,
  subagentId: string,
  taskId: string,
): ForegroundTaskDetachState {
  let detached = false;
  let resolveDetach: ((value: ForegroundTaskDetachResolution) => void) | null =
    null;
  const detachPromise = new Promise<ForegroundTaskDetachResolution>(
    (resolve) => {
      resolveDetach = resolve;
    },
  );

  return {
    detachPromise,
    requestDetach: () => {
      if (detached || resolveDetach === null) {
        return null;
      }

      detached = true;
      bgTask.foregroundDetached = true;
      updateSubagent(subagentId, { isBackground: true });

      const resolution = {
        taskId,
        outputFile: bgTask.outputFile,
      };
      resolveDetach(resolution);
      return resolution;
    },
  };
}

function resolveParentScope(parentScope?: {
  agentId: string;
  conversationId: string;
}): { agentId: string; conversationId: string } | undefined {
  if (parentScope?.agentId) {
    return {
      agentId: parentScope.agentId,
      conversationId: parentScope.conversationId || "default",
    };
  }

  try {
    return {
      agentId: getCurrentAgentId(),
      conversationId: getConversationId() ?? "default",
    };
  } catch {
    return undefined;
  }
}

/**
 * Wait briefly for a background subagent to publish its agent URL.
 * This keeps Task mostly non-blocking while allowing static transcript rows
 * to include an ADE link in the common case.
 */
export async function waitForBackgroundSubagentLink(
  subagentId: string,
  timeoutMs: number | null = null,
  signal?: AbortSignal,
): Promise<void> {
  const deadline =
    timeoutMs !== null && timeoutMs > 0 ? Date.now() + timeoutMs : null;

  while (true) {
    if (signal?.aborted) {
      return;
    }

    const agent = getSubagentSnapshot().agents.find((a) => a.id === subagentId);
    if (!agent) {
      return;
    }
    if (agent.agentURL) {
      return;
    }
    if (agent.status === "error" || agent.status === "completed") {
      return;
    }
    if (deadline !== null && Date.now() >= deadline) {
      return;
    }

    await sleep(BACKGROUND_STARTUP_POLL_MS);
  }
}

/**
 * Spawn a background subagent task and return task metadata immediately.
 * Notification/hook behavior is identical to Task's background path.
 */
export function spawnBackgroundSubagentTask(
  args: SpawnBackgroundSubagentTaskArgs,
): SpawnBackgroundSubagentTaskResult {
  assertBackgroundTaskCapacity();

  const {
    subagentType,
    prompt,
    description,
    model,
    toolCallId,
    existingAgentId,
    existingConversationId,
    maxTurns,
    budgetTokens,
    forkedContext,
    parentScope,
    silentCompletion,
    emitCompletionNotification,
    completionSummary,
    onComplete,
    deps,
    decomposition,
  } = args;
  const shouldEmitCompletionNotification =
    emitCompletionNotification ?? !silentCompletion;

  const resolvedParentScope = resolveParentScope(parentScope);

  const spawnSubagentFn = deps?.spawnSubagentImpl ?? spawnSubagent;
  const addToMessageQueueFn = deps?.addToMessageQueueImpl ?? addToMessageQueue;
  const formatTaskNotificationFn =
    deps?.formatTaskNotificationImpl ?? formatTaskNotification;
  const runSubagentStopHooksFn =
    deps?.runSubagentStopHooksImpl ?? runSubagentStopHooks;
  const generateSubagentIdFn =
    deps?.generateSubagentIdImpl ?? generateSubagentId;
  const registerSubagentFn = deps?.registerSubagentImpl ?? registerSubagent;
  const completeSubagentFn = deps?.completeSubagentImpl ?? completeSubagent;
  const getSubagentSnapshotFn =
    deps?.getSubagentSnapshotImpl ?? getSubagentSnapshot;

  const subagentId = generateSubagentIdFn();
  registerSubagentFn(
    subagentId,
    subagentType,
    description,
    toolCallId,
    true,
    silentCompletion,
    resolvedParentScope,
  );

  const taskId = getNextTaskId();
  const outputFile = createBackgroundOutputFile(taskId);
  const abortController = new AbortController();

  const bgTask: BackgroundTask = {
    description,
    subagentType,
    subagentId,
    status: "running",
    output: [],
    startTime: new Date(),
    outputFile,
    abortController,
  };
  backgroundTasks.set(taskId, bgTask);
  const metadata = getTaskExecutionMetadata(budgetTokens);
  writeTaskTranscriptStart(outputFile, description, subagentType, metadata);

  // Intentionally fire-and-forget: background tasks own their lifecycle and
  // capture failures in task state/transcripts instead of surfacing a promise
  // back to the caller.
  spawnSubagentFn(
    subagentType,
    prompt,
    model,
    subagentId,
    abortController.signal,
    existingAgentId,
    existingConversationId,
    maxTurns,
    forkedContext,
    budgetTokens,
  )
    .then(async (result) => {
      bgTask.status = result.success ? "completed" : "failed";
      if (result.error) {
        bgTask.error = result.error;
      }

      const header = buildTaskResultHeader(
        subagentType,
        subagentId,
        result,
        result.success ? "success" : "error",
        metadata,
        decomposition,
      );
      writeTaskTranscriptResult(outputFile, result, header);
      if (result.success) {
        setBackgroundTaskOutput(bgTask, result.report || "");
      }
      scheduleBackgroundTaskCleanup(taskId);

      completeSubagentFn(subagentId, {
        success: result.success,
        error: result.error,
        totalTokens: result.totalTokens,
      });

      try {
        await onComplete?.({ success: result.success, error: result.error });
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        appendToOutputFile(outputFile, `[onComplete error] ${errorMessage}\n`);
      }

      if (shouldEmitCompletionNotification) {
        const subagentSnapshot = getSubagentSnapshotFn();
        const subagentEntry = subagentSnapshot.agents.find(
          (agent) => agent.id === subagentId,
        );
        const durationMs = Math.max(0, Date.now() - bgTask.startTime.getTime());

        const fullResult = result.success
          ? `${header}\n\n${result.report || ""}`
          : `${header}\n\nError: ${result.error || "Subagent execution failed"}`;
        const userCwd = process.env.USER_CWD || process.cwd();
        const { content: truncatedResult } = truncateByChars(
          fullResult,
          LIMITS.TASK_OUTPUT_CHARS,
          "Task",
          { workingDirectory: userCwd, toolName: "Task" },
        );

        const defaultSummary = `Agent "${description}" ${result.success ? "completed" : "failed"}`;
        const summary = await resolveCompletionSummary(
          defaultSummary,
          completionSummary,
          { success: result.success, error: result.error },
        );

        const notificationXml = formatTaskNotificationFn({
          taskId,
          status: result.success ? "completed" : "failed",
          summary,
          result: truncatedResult,
          outputFile,
          usage: {
            totalTokens: result.totalTokens,
            toolUses:
              subagentEntry === undefined
                ? undefined
                : getSubagentToolCount(subagentEntry),
            durationMs,
          },
        });
        addToMessageQueueFn({
          kind: "task_notification",
          text: notificationXml,
          agentId: resolvedParentScope?.agentId,
          conversationId: resolvedParentScope?.conversationId,
        });
      }

      runSubagentStopHooksFn(
        subagentType,
        subagentId,
        result.success,
        result.error,
        result.agentId,
        result.conversationId,
      ).catch(() => {
        // Silently ignore hook errors
      });
    })
    .catch(async (error) => {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      bgTask.status = "failed";
      bgTask.error = errorMessage;
      appendToOutputFile(outputFile, `[error] ${errorMessage}\n`);
      scheduleBackgroundTaskCleanup(taskId);
      completeSubagentFn(subagentId, { success: false, error: errorMessage });

      try {
        await onComplete?.({ success: false, error: errorMessage });
      } catch (onCompleteError) {
        const callbackMessage =
          onCompleteError instanceof Error
            ? onCompleteError.message
            : String(onCompleteError);
        appendToOutputFile(
          outputFile,
          `[onComplete error] ${callbackMessage}\n`,
        );
      }

      if (shouldEmitCompletionNotification) {
        const subagentSnapshot = getSubagentSnapshotFn();
        const subagentEntry = subagentSnapshot.agents.find(
          (agent) => agent.id === subagentId,
        );
        const durationMs = Math.max(0, Date.now() - bgTask.startTime.getTime());
        const header = buildTaskResultHeader(
          subagentType,
          subagentId,
          {
            agentId: existingAgentId ?? "",
            conversationId: existingConversationId,
          },
          "error",
          metadata,
          decomposition,
        );
        const defaultSummary = `Agent "${description}" failed`;
        const summary = await resolveCompletionSummary(
          defaultSummary,
          completionSummary,
          { success: false, error: errorMessage },
        );

        const notificationXml = formatTaskNotificationFn({
          taskId,
          status: "failed",
          summary,
          result: `${header}\n\nError: ${errorMessage}`,
          outputFile,
          usage: {
            toolUses:
              subagentEntry === undefined
                ? undefined
                : getSubagentToolCount(subagentEntry),
            durationMs,
          },
        });
        addToMessageQueueFn({
          kind: "task_notification",
          text: notificationXml,
          agentId: resolvedParentScope?.agentId,
          conversationId: resolvedParentScope?.conversationId,
        });
      }

      runSubagentStopHooksFn(
        subagentType,
        subagentId,
        false,
        errorMessage,
        existingAgentId,
        existingConversationId,
      ).catch(() => {
        // Silently ignore hook errors
      });
    });

  return { taskId, outputFile, subagentId };
}

/**
 * Task tool - Launch a specialized subagent to handle complex tasks
 */
export async function task(args: TaskArgs): Promise<string> {
  const { command = "run", model, toolCallId, signal } = args;

  // Handle refresh command - re-discover subagents from .letta/agents/ directories
  if (command === "refresh") {
    // Clear the cache to force re-discovery
    clearSubagentConfigCache();

    // Discover subagents from global and project directories
    const { subagents, errors } = await discoverSubagents();

    // Get all configs (builtins + discovered) to report accurate count
    const allConfigs = await getAllSubagentConfigs();
    const totalCount = Object.keys(allConfigs).length;
    const customCount = subagents.length;

    // Log any errors
    if (errors.length > 0) {
      for (const error of errors) {
        console.warn(
          `Subagent discovery error: ${error.path}: ${error.message}`,
        );
      }
    }

    const errorSuffix = errors.length > 0 ? `, ${errors.length} error(s)` : "";
    return `Refreshed subagents list: found ${totalCount} total (${customCount} custom)${errorSuffix}`;
  }

  // Determine if deploying an existing agent
  const isDeployingExisting = Boolean(args.agent_id || args.conversation_id);
  const recursionLimitError = getTaskRecursionLimitError(process.env);
  if (recursionLimitError) {
    return recursionLimitError;
  }

  // Validate required parameters based on mode
  if (isDeployingExisting) {
    // Deploying existing agent: prompt and description required, subagent_type optional
    validateRequiredParams(args, ["prompt", "description"], "Task");
  } else {
    // Creating new agent: subagent_type, prompt, and description required
    validateRequiredParams(
      args,
      ["subagent_type", "prompt", "description"],
      "Task",
    );
  }

  // Extract validated params
  const inputPrompt = args.prompt as string;
  const description = args.description as string;

  // For existing agents, default subagent_type to "general-purpose" for permissions
  const subagent_type = isDeployingExisting
    ? args.subagent_type || "general-purpose"
    : (args.subagent_type as string);

  // Get all available subagent configs (built-in + custom)
  const allConfigs = await getAllSubagentConfigs();

  // Validate subagent type
  if (!(subagent_type in allConfigs)) {
    const available = Object.keys(allConfigs).join(", ");
    return `Error: Invalid subagent type "${subagent_type}". Available types: ${available}`;
  }

  // For existing agents, only allow explore or general-purpose
  if (isDeployingExisting && !VALID_DEPLOY_TYPES.has(subagent_type)) {
    return `Error: When deploying an existing agent, subagent_type must be "explore" (read-only) or "general-purpose" (read-write). Got: "${subagent_type}"`;
  }

  // If subagent config requires forked context, fork the parent conversation
  const config = allConfigs[subagent_type];
  if (!config) {
    return `Error: Invalid subagent type "${subagent_type}"`;
  }
  let effectiveAgentId = args.agent_id;
  let effectiveConversationId = args.conversation_id;

  if (config.fork) {
    if (args.agent_id || args.conversation_id) {
      return "Error: Subagent type with fork: true cannot be combined with agent_id or conversation_id";
    }
    try {
      const client = await getClient();
      const parentAgentId = getCurrentAgentId();
      const parentConvId = getConversationId() ?? "default";
      const forkedConv = (await client.post(
        `/v1/conversations/${encodeURIComponent(parentConvId)}/fork`,
        {
          query: parentConvId === "default" ? { agent_id: parentAgentId } : {},
        },
      )) as { id: string };
      effectiveAgentId = parentAgentId;
      effectiveConversationId = forkedConv.id;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      return `Error: Failed to fork parent conversation: ${errorMessage}`;
    }
  }

  const prompt = inputPrompt;
  const taskMetadata = getTaskExecutionMetadata(args.budget_tokens);

  const isBackground = args.run_in_background ?? config.background;
  const resolvedParentScope = resolveParentScope(args.parentScope);

  // Capture decomposition metadata for integration synthesis
  const decomposition = {
    owned_files: args.owned_files,
    acceptance_criteria: args.acceptance_criteria,
  };

  // Handle background execution
  if (isBackground) {
    const { taskId, outputFile, subagentId } = spawnBackgroundSubagentTask({
      subagentType: subagent_type,
      prompt,
      description,
      model,
      toolCallId,
      existingAgentId: effectiveAgentId,
      existingConversationId: effectiveConversationId,
      maxTurns: args.max_turns,
      budgetTokens: taskMetadata.budgetTokens,
      forkedContext: config.fork,
      parentScope: resolvedParentScope,
      decomposition,
    });

    await waitForBackgroundSubagentLink(subagentId, null, signal);

    // Extract Letta agent ID from subagent state (available after link resolves)
    const linkedAgent = getSubagentSnapshot().agents.find(
      (a) => a.id === subagentId,
    );
    const agentId = linkedAgent?.agentURL?.split("/agents/")[1] ?? null;
    const agentIdLine = agentId ? `\nAgent ID: ${agentId}` : "";

    return `Task running in background with task ID: ${taskId}${agentIdLine}\nOutput file: ${outputFile}\n\nYou will be notified automatically when this task completes — a <task-notification> message will be delivered with the result. No need to poll, sleep-wait, or check the output file. Just continue with your current work.`;
  }

  // Register subagent with state store for UI display (foreground path)
  const subagentId = generateSubagentId();
  registerSubagent(
    subagentId,
    subagent_type,
    description,
    toolCallId,
    false,
    false,
    resolvedParentScope,
  );

  // Foreground tasks now also write transcripts so users can inspect full output
  // even when inline content is truncated.
  const foregroundTaskId = getNextTaskId();
  const outputFile = createBackgroundOutputFile(foregroundTaskId);
  writeTaskTranscriptStart(
    outputFile,
    description,
    subagent_type,
    taskMetadata,
  );

  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  signal?.addEventListener("abort", onAbort, { once: true });

  const bgTask: BackgroundTask = {
    description,
    subagentType: subagent_type,
    subagentId,
    status: "running",
    output: [],
    startTime: new Date(),
    outputFile,
    abortController,
  };

  const detachState = createForegroundTaskDetachState(
    bgTask,
    subagentId,
    foregroundTaskId,
  );
  const unregisterDetachHandler = registerForegroundTaskDetachHandler(
    subagentId,
    () => {
      if (backgroundTasks.has(foregroundTaskId)) {
        return null;
      }
      backgroundTasks.set(foregroundTaskId, bgTask);
      return detachState.requestDetach();
    },
  );

  try {
    const subagentPromise = spawnSubagent(
      subagent_type,
      prompt,
      model,
      subagentId,
      abortController.signal,
      effectiveAgentId,
      effectiveConversationId,
      args.max_turns,
      config.fork,
      taskMetadata.budgetTokens,
    );

    const awaited = await Promise.race([
      subagentPromise.then((result) => ({ kind: "result" as const, result })),
      detachState.detachPromise.then((detached) => ({
        kind: "detached" as const,
        detached,
      })),
    ]);

    if (awaited.kind === "detached") {
      unregisterDetachHandler();
      signal?.removeEventListener("abort", onAbort);

      void subagentPromise
        .then(async (result) => {
          bgTask.status = result.success ? "completed" : "failed";
          if (result.error) {
            bgTask.error = result.error;
          }

          const header = buildTaskResultHeader(
            subagent_type,
            subagentId,
            result,
            result.success ? "success" : "error",
            taskMetadata,
            decomposition,
          );
          writeTaskTranscriptResult(outputFile, result, header);
          if (result.success) {
            setBackgroundTaskOutput(bgTask, result.report || "");
          }
          scheduleBackgroundTaskCleanup(foregroundTaskId);

          completeSubagent(subagentId, {
            success: result.success,
            error: result.error,
            totalTokens: result.totalTokens,
          });

          const subagentSnapshot = getSubagentSnapshot();
          const subagentEntry = subagentSnapshot.agents.find(
            (agent) => agent.id === subagentId,
          );
          const durationMs = Math.max(
            0,
            Date.now() - bgTask.startTime.getTime(),
          );
          const fullResult = result.success
            ? `${header}\n\n${result.report || ""}`
            : `${header}\n\nError: ${result.error || "Subagent execution failed"}`;
          const userCwd = process.env.USER_CWD || process.cwd();
          const { content: truncatedResult } = truncateByChars(
            fullResult,
            LIMITS.TASK_OUTPUT_CHARS,
            "Task",
            { workingDirectory: userCwd, toolName: "Task" },
          );
          const notificationXml = formatTaskNotification({
            taskId: foregroundTaskId,
            status: result.success ? "completed" : "failed",
            summary: `Agent "${description}" ${result.success ? "completed" : "failed"}`,
            result: truncatedResult,
            outputFile,
            usage: {
              totalTokens: result.totalTokens,
              toolUses:
                subagentEntry === undefined
                  ? undefined
                  : getSubagentToolCount(subagentEntry),
              durationMs,
            },
          });
          addToMessageQueue({
            kind: "task_notification",
            text: notificationXml,
            agentId: resolvedParentScope?.agentId,
            conversationId: resolvedParentScope?.conversationId,
          });

          runSubagentStopHooks(
            subagent_type,
            subagentId,
            result.success,
            result.error,
            result.agentId,
            result.conversationId,
          ).catch(() => {
            // Silently ignore hook errors
          });
        })
        .catch((error) => {
          const errorMessage =
            error instanceof Error ? error.message : String(error);
          bgTask.status = "failed";
          bgTask.error = errorMessage;
          appendToOutputFile(outputFile, `[error] ${errorMessage}\n`);
          scheduleBackgroundTaskCleanup(foregroundTaskId);
          completeSubagent(subagentId, { success: false, error: errorMessage });

          const header = buildTaskResultHeader(
            subagent_type,
            subagentId,
            {
              agentId: effectiveAgentId ?? "",
              conversationId: effectiveConversationId,
            },
            "error",
            taskMetadata,
            decomposition,
          );
          const notificationXml = formatTaskNotification({
            taskId: foregroundTaskId,
            status: "failed",
            summary: `Agent "${description}" failed`,
            result: `${header}\n\nError: ${errorMessage}`,
            outputFile,
          });
          addToMessageQueue({
            kind: "task_notification",
            text: notificationXml,
            agentId: resolvedParentScope?.agentId,
            conversationId: resolvedParentScope?.conversationId,
          });

          runSubagentStopHooks(
            subagent_type,
            subagentId,
            false,
            errorMessage,
            effectiveAgentId,
            effectiveConversationId,
          ).catch(() => {
            // Silently ignore hook errors
          });
        })
        .finally(() => {
          unregisterDetachHandler();
          signal?.removeEventListener("abort", onAbort);
        });

      return `Task detached to background with task ID: ${awaited.detached.taskId}\nOutput file: ${awaited.detached.outputFile}\n\nYou will be notified automatically when this task completes — a <task-notification> message will be delivered with the result. No need to poll, sleep-wait, or check the output file. Just continue with your current work.`;
    }

    const result = awaited.result;
    unregisterDetachHandler();
    signal?.removeEventListener("abort", onAbort);

    // Mark subagent as completed in state store
    completeSubagent(subagentId, {
      success: result.success,
      error: result.error,
      totalTokens: result.totalTokens,
    });

    // Run SubagentStop hooks (fire-and-forget)
    runSubagentStopHooks(
      subagent_type,
      subagentId,
      result.success,
      result.error,
      result.agentId,
      result.conversationId,
    ).catch(() => {
      // Silently ignore hook errors
    });

    if (!result.success) {
      const errorMessage = result.error || "Subagent execution failed";
      const failedResult: TaskRunResult = {
        ...result,
        error: errorMessage,
      };
      const header = buildTaskResultHeader(
        subagent_type,
        subagentId,
        failedResult,
        "error",
        taskMetadata,
        decomposition,
      );
      writeTaskTranscriptResult(outputFile, failedResult, header);
      return `${header}\n\nError: ${errorMessage}\nOutput file: ${outputFile}`;
    }

    // Include stable subagent metadata so orchestrators can attribute results.
    // Keep the tool return type as a string for compatibility.
    const header = buildTaskResultHeader(
      subagent_type,
      subagentId,
      result,
      "success",
      taskMetadata,
      decomposition,
    );

    const fullOutput = `${header}\n\n${result.report}`;
    writeTaskTranscriptResult(outputFile, result, header);

    const userCwd = process.env.USER_CWD || process.cwd();

    // Apply truncation to prevent excessive token usage (same pattern as Bash tool)
    const { content: truncatedOutput } = truncateByChars(
      fullOutput,
      LIMITS.TASK_OUTPUT_CHARS,
      "Task",
      { workingDirectory: userCwd, toolName: "Task" },
    );

    return `${truncatedOutput}\nOutput file: ${outputFile}`;
  } catch (error) {
    unregisterDetachHandler();
    signal?.removeEventListener("abort", onAbort);
    const errorMessage = error instanceof Error ? error.message : String(error);
    const header = buildTaskResultHeader(
      subagent_type,
      subagentId,
      {
        agentId: effectiveAgentId ?? "",
        conversationId: effectiveConversationId,
      },
      "error",
      taskMetadata,
      decomposition,
    );
    completeSubagent(subagentId, { success: false, error: errorMessage });

    // Run SubagentStop hooks for error case (fire-and-forget)
    runSubagentStopHooks(
      subagent_type,
      subagentId,
      false,
      errorMessage,
      effectiveAgentId,
      effectiveConversationId,
    ).catch(() => {
      // Silently ignore hook errors
    });

    appendToOutputFile(
      outputFile,
      `${header}\n\n[error] ${errorMessage}\n\n[Task failed]\n`,
    );
    return `${header}\n\nError: ${errorMessage}\nOutput file: ${outputFile}`;
  }
}
