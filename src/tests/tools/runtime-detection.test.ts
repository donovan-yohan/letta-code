import { afterEach, describe, expect, test } from "bun:test";
import {
  detectRuntimeMismatches,
  detectRuntimePins,
  getActiveNodeVersion,
} from "../../cli/helpers/runtimeDetection";
import { TestDirectory } from "../helpers/testFs";

describe("Runtime detection", () => {
  let testDir: TestDirectory | undefined;

  afterEach(() => {
    testDir?.cleanup();
    testDir = undefined;
  });

  test("detects .nvmrc with a version number", () => {
    testDir = new TestDirectory();
    testDir.createFile(".nvmrc", "20.11.0");
    const pins = detectRuntimePins(testDir.path);
    expect(pins).toHaveLength(1);
    expect(pins[0]!.tool).toBe("nvm");
    expect(pins[0]!.fileName).toBe(".nvmrc");
    expect(pins[0]!.pinnedVersion).toBe("20.11.0");
  });

  test("detects .nvmrc with v-prefixed version", () => {
    testDir = new TestDirectory();
    testDir.createFile(".nvmrc", "v22.0.0");
    const pins = detectRuntimePins(testDir.path);
    expect(pins).toHaveLength(1);
    expect(pins[0]!.pinnedVersion).toBe("22.0.0");
  });

  test("detects .node-version", () => {
    testDir = new TestDirectory();
    testDir.createFile(".node-version", "18");
    const pins = detectRuntimePins(testDir.path);
    expect(pins).toHaveLength(1);
    expect(pins[0]!.fileName).toBe(".node-version");
  });

  test("skips .nvmrc with lts/* special value", () => {
    testDir = new TestDirectory();
    testDir.createFile(".nvmrc", "lts/iron");
    const pins = detectRuntimePins(testDir.path);
    expect(pins).toHaveLength(0);
  });

  test("detects .tool-versions with nodejs entry", () => {
    testDir = new TestDirectory();
    testDir.createFile(".tool-versions", "nodejs 20.11.0\npython 3.12.0");
    const pins = detectRuntimePins(testDir.path);
    expect(pins).toHaveLength(1);
    expect(pins[0]!.tool).toBe("asdf");
    expect(pins[0]!.pinnedVersion).toBe("20.11.0");
  });

  test("detects package.json volta.node field", () => {
    testDir = new TestDirectory();
    testDir.createFile(
      "package.json",
      JSON.stringify({ volta: { node: "20.0.0" } }),
    );
    const pins = detectRuntimePins(testDir.path);
    expect(pins).toHaveLength(1);
    expect(pins[0]!.tool).toBe("volta");
    expect(pins[0]!.pinnedVersion).toBe("20.0.0");
  });

  test("returns empty array when no pin files exist", () => {
    testDir = new TestDirectory();
    const pins = detectRuntimePins(testDir.path);
    expect(pins).toHaveLength(0);
  });

  test("getActiveNodeVersion returns version without v prefix", () => {
    const version = getActiveNodeVersion();
    expect(version).not.toMatch(/^v/);
    expect(version).toMatch(/^\d+/);
  });
});

describe("Runtime mismatch detection", () => {
  let testDir: TestDirectory | undefined;

  afterEach(() => {
    testDir?.cleanup();
    testDir = undefined;
  });

  test("returns mismatches when major versions differ", () => {
    testDir = new TestDirectory();
    testDir.createFile(".nvmrc", "999.0.0");
    const mismatches = detectRuntimeMismatches(testDir.path);
    expect(mismatches.length).toBeGreaterThanOrEqual(1);
    expect(mismatches[0]!.tool).toBe("nvm");
    expect(mismatches[0]!.pinnedVersion).toBe("999.0.0");
  });

  test("returns empty when major versions match", () => {
    testDir = new TestDirectory();
    const currentVersion = getActiveNodeVersion();
    const major = currentVersion.split(".")[0]!;
    testDir.createFile(".nvmrc", major);
    const mismatches = detectRuntimeMismatches(testDir.path);
    expect(mismatches).toHaveLength(0);
  });
});
