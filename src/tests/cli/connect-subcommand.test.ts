import { describe, expect, mock, test } from "bun:test";
import { runConnectSubcommand } from "../../cli/subcommands/connect";
import {
  buildByokProviderAliases,
  isValidCustomProviderBaseUrl,
} from "../../providers/byok-providers";

function createIoDeps() {
  const stdout: string[] = [];
  const stderr: string[] = [];

  return {
    stdout,
    stderr,
    deps: {
      stdout: (message: string) => stdout.push(message),
      stderr: (message: string) => stderr.push(message),
      isTTY: () => true,
      ensureSettingsReady: mock(() => Promise.resolve()),
      promptSecret: mock(() => Promise.resolve("prompted-key")),
      checkProviderApiKey: mock(() => Promise.resolve()),
      createOrUpdateProvider: mock(() => Promise.resolve({ id: "provider-1" })),
      isChatGPTOAuthConnected: mock(() => Promise.resolve(false)),
      runChatGPTOAuthConnectFlow: mock(() =>
        Promise.resolve({ providerName: "chatgpt-plus-pro" }),
      ),
    },
  };
}

describe("connect subcommand", () => {
  test("runs OAuth flow for codex alias", async () => {
    const { stdout, deps } = createIoDeps();

    const exitCode = await runConnectSubcommand(["codex"], deps);

    expect(exitCode).toBe(0);
    expect(deps.ensureSettingsReady).toHaveBeenCalledTimes(1);
    expect(deps.runChatGPTOAuthConnectFlow).toHaveBeenCalledTimes(1);
    expect(stdout.join("\n")).toContain(
      "Successfully connected to ChatGPT OAuth.",
    );
  });

  test("connects API key provider from positional key", async () => {
    const { deps } = createIoDeps();

    const exitCode = await runConnectSubcommand(
      ["anthropic", "sk-ant-123"],
      deps,
    );

    expect(exitCode).toBe(0);
    expect(deps.checkProviderApiKey).toHaveBeenCalledWith(
      "anthropic",
      "sk-ant-123",
    );
    expect(deps.createOrUpdateProvider).toHaveBeenCalledWith(
      "anthropic",
      "lc-anthropic",
      "sk-ant-123",
    );
  });

  test("returns error for missing key in non-TTY mode", async () => {
    const { stderr, deps } = createIoDeps();
    const nonTtyDeps = { ...deps, isTTY: () => false };

    const exitCode = await runConnectSubcommand(["openai"], nonTtyDeps);

    expect(exitCode).toBe(1);
    expect(stderr.join("\n")).toContain("Missing API key");
    expect(nonTtyDeps.promptSecret).not.toHaveBeenCalled();
  });

  test("prompts for missing key in TTY mode", async () => {
    const { deps } = createIoDeps();

    const exitCode = await runConnectSubcommand(["gemini"], deps);

    expect(exitCode).toBe(0);
    expect(deps.promptSecret).toHaveBeenCalledTimes(1);
    expect(deps.checkProviderApiKey).toHaveBeenCalledWith(
      "google_ai",
      "prompted-key",
    );
  });

  test("validates bedrock iam required flags", async () => {
    const { stderr, deps } = createIoDeps();

    const exitCode = await runConnectSubcommand(
      ["bedrock", "--method", "iam", "--access-key", "AKIA123"],
      deps,
    );

    expect(exitCode).toBe(1);
    expect(stderr.join("\n")).toContain("Missing IAM fields");
  });

  test("validates required custom provider flags", async () => {
    const { stderr, deps } = createIoDeps();

    const exitCode = await runConnectSubcommand(["custom"], deps);

    expect(exitCode).toBe(1);
    expect(stderr.join("\n")).toContain("Custom provider requires --api-shape");
  });

  test("connects custom openai-like provider", async () => {
    const { deps } = createIoDeps();

    const exitCode = await runConnectSubcommand(
      [
        "custom",
        "--api-shape",
        "openai-like",
        "--base-url",
        "https://api.example.com",
        "--api-key",
        "sk-custom-123",
        "--models",
        "gpt-4.1, gpt-4o-mini",
      ],
      deps,
    );

    expect(exitCode).toBe(0);
    expect(deps.checkProviderApiKey).toHaveBeenCalledWith(
      "openai_like",
      "sk-custom-123",
      {
        apiShape: "openai-like",
        baseUrl: "https://api.example.com",
        models: ["gpt-4.1", "gpt-4o-mini"],
      },
    );
    expect(deps.createOrUpdateProvider).toHaveBeenCalledWith(
      "openai_like",
      "lc-custom-openai",
      "sk-custom-123",
      {
        apiShape: "openai-like",
        baseUrl: "https://api.example.com",
        models: ["gpt-4.1", "gpt-4o-mini"],
      },
    );
  });

  test("connects custom anthropic-like provider", async () => {
    const { deps } = createIoDeps();

    const exitCode = await runConnectSubcommand(
      [
        "custom",
        "--api-shape",
        "anthropic-like",
        "--base-url",
        "https://api.example.com",
        "--api-key",
        "sk-custom-ant-123",
        "--models",
        "claude-sonnet-4, claude-haiku-4",
      ],
      deps,
    );

    expect(exitCode).toBe(0);
    expect(deps.checkProviderApiKey).toHaveBeenCalledWith(
      "anthropic_like",
      "sk-custom-ant-123",
      {
        apiShape: "anthropic-like",
        baseUrl: "https://api.example.com",
        models: ["claude-sonnet-4", "claude-haiku-4"],
      },
    );
    expect(deps.createOrUpdateProvider).toHaveBeenCalledWith(
      "anthropic_like",
      "lc-custom-anthropic",
      "sk-custom-ant-123",
      {
        apiShape: "anthropic-like",
        baseUrl: "https://api.example.com",
        models: ["claude-sonnet-4", "claude-haiku-4"],
      },
    );
  });
});

describe("custom provider helpers", () => {
  test("rejects custom base URLs with embedded credentials", () => {
    expect(isValidCustomProviderBaseUrl("https://user:pass@example.com")).toBe(
      false,
    );
  });

  test("seeds aliases for both built-in custom provider variants", () => {
    const aliases = buildByokProviderAliases([]);

    expect(aliases["lc-custom-openai"]).toBe("openai");
    expect(aliases["lc-custom-anthropic"]).toBe("anthropic");
  });
});
