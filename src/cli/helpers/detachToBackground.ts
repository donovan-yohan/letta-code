type ForegroundTaskDetachResult = {
  taskId: string;
  outputFile: string;
};

type ForegroundTaskDetachHandler = () => ForegroundTaskDetachResult | null;
type ForegroundBashDetachHandler = () => ForegroundTaskDetachResult | null;

const foregroundTaskDetachHandlers = new Map<
  string,
  ForegroundTaskDetachHandler
>();
let foregroundBashDetachHandler: ForegroundBashDetachHandler | null = null;

export function registerForegroundTaskDetachHandler(
  subagentId: string,
  handler: ForegroundTaskDetachHandler,
): () => void {
  foregroundTaskDetachHandlers.set(subagentId, handler);
  return () => {
    if (foregroundTaskDetachHandlers.get(subagentId) === handler) {
      foregroundTaskDetachHandlers.delete(subagentId);
    }
  };
}

export function requestForegroundTaskDetach(
  subagentId: string,
): ForegroundTaskDetachResult | null {
  return foregroundTaskDetachHandlers.get(subagentId)?.() ?? null;
}

export function listForegroundTaskDetachIds(): string[] {
  return Array.from(foregroundTaskDetachHandlers.keys());
}

export function registerForegroundBashDetachHandler(
  handler: ForegroundBashDetachHandler,
): () => void {
  foregroundBashDetachHandler = handler;
  return () => {
    if (foregroundBashDetachHandler === handler) {
      foregroundBashDetachHandler = null;
    }
  };
}

export function requestForegroundBashDetach(): ForegroundTaskDetachResult | null {
  return foregroundBashDetachHandler?.() ?? null;
}

export function hasForegroundBashDetachHandler(): boolean {
  return foregroundBashDetachHandler !== null;
}

export function clearDetachToBackgroundStateForTests(): void {
  foregroundTaskDetachHandlers.clear();
  foregroundBashDetachHandler = null;
}
