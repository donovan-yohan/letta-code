import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface RuntimeVersionInfo {
  tool: string; // e.g., "nvm", "mise", "asdf", "volta"
  fileName: string; // e.g., ".nvmrc"
  pinnedVersion: string; // e.g., "20" or "20.11.0"
}

export interface RuntimeMismatch {
  tool: string;
  pinnedFile: string;
  pinnedVersion: string;
  activeVersion: string;
}

/**
 * Extract major version number from a version string.
 * E.g., "20.11.0" -> "20", "v22.0.0" -> "22", "20" -> "20"
 */
function extractMajorVersion(version: string): string {
  // Remove 'v' prefix if present
  const cleaned = version.replace(/^v/, "");
  // Extract the major version (first number before dot)
  const match = cleaned.match(/^(\d+)/);
  return match?.[1] ?? cleaned;
}

/**
 * Parse .nvmrc file content to extract version.
 * Handles formats: "20", "20.11.0", "v20.11.0", "lts/*", "node"
 */
function parseNvmrcContent(content: string): string | null {
  const trimmed = content.trim();
  // Skip special values like "lts/*" or "node" - we can't compare these
  if (trimmed.startsWith("lts/") || trimmed === "node") {
    return null;
  }
  // Remove 'v' prefix if present
  return trimmed.replace(/^v/, "") || null;
}

/**
 * Parse .node-version file content to extract version.
 * Same format as .nvmrc
 */
function parseNodeVersionContent(content: string): string | null {
  return parseNvmrcContent(content);
}

/**
 * Parse .tool-versions file to extract nodejs version.
 * Format: "nodejs 20.11.0" (one entry per line)
 */
function parseToolVersionsContent(content: string): string | null {
  const lines = content.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    // Look for lines starting with "nodejs" or "node"
    const match = trimmed.match(/^node(?:js)?\s+(\S+)/);
    if (match) {
      return (match[1] ?? "").replace(/^v/, "");
    }
  }
  return null;
}

/**
 * Parse mise.toml file to extract node version (basic regex parsing).
 * Looks for [tools] section with node = "..."
 */
function parseMiseTomlContent(content: string): string | null {
  // Simple regex to find [tools] section and node entry
  // This is a basic implementation - doesn't handle all TOML features
  const toolsSectionMatch = content.match(/\[tools\]([\s\S]*?)(?=\[|$)/);
  if (!toolsSectionMatch) {
    return null;
  }

  const toolsSection = toolsSectionMatch[1] ?? "";
  // Look for node = "version" or node = version
  const nodeMatch = toolsSection.match(/node\s*=\s*["']?([^"'\s]+)["']?/);
  if (nodeMatch) {
    return (nodeMatch[1] ?? "").replace(/^v/, "");
  }

  return null;
}

/**
 * Parse package.json to check for volta.node field.
 */
function parsePackageJsonContent(content: string): string | null {
  try {
    const pkg = JSON.parse(content);
    const voltaNode = pkg?.volta?.node;
    if (typeof voltaNode === "string") {
      return voltaNode.replace(/^v/, "");
    }
  } catch {
    // Invalid JSON, ignore
  }
  return null;
}

/**
 * Detect version manager pin files in the given directory.
 * Checks for: .nvmrc, .node-version, mise.toml, .tool-versions, package.json (volta)
 */
export function detectRuntimePins(cwd: string): RuntimeVersionInfo[] {
  const pins: RuntimeVersionInfo[] = [];

  // Check .nvmrc
  const nvmrcPath = join(cwd, ".nvmrc");
  if (existsSync(nvmrcPath)) {
    try {
      const content = readFileSync(nvmrcPath, "utf-8");
      const version = parseNvmrcContent(content);
      if (version) {
        pins.push({
          tool: "nvm",
          fileName: ".nvmrc",
          pinnedVersion: version,
        });
      }
    } catch {
      // Ignore read errors
    }
  }

  // Check .node-version
  const nodeVersionPath = join(cwd, ".node-version");
  if (existsSync(nodeVersionPath)) {
    try {
      const content = readFileSync(nodeVersionPath, "utf-8");
      const version = parseNodeVersionContent(content);
      if (version) {
        pins.push({
          tool: "nvm", // .node-version is also used by nvm and other tools
          fileName: ".node-version",
          pinnedVersion: version,
        });
      }
    } catch {
      // Ignore read errors
    }
  }

  // Check .tool-versions (asdf)
  const toolVersionsPath = join(cwd, ".tool-versions");
  if (existsSync(toolVersionsPath)) {
    try {
      const content = readFileSync(toolVersionsPath, "utf-8");
      const version = parseToolVersionsContent(content);
      if (version) {
        pins.push({
          tool: "asdf",
          fileName: ".tool-versions",
          pinnedVersion: version,
        });
      }
    } catch {
      // Ignore read errors
    }
  }

  // Check mise.toml
  const misePath = join(cwd, "mise.toml");
  if (existsSync(misePath)) {
    try {
      const content = readFileSync(misePath, "utf-8");
      const version = parseMiseTomlContent(content);
      if (version) {
        pins.push({
          tool: "mise",
          fileName: "mise.toml",
          pinnedVersion: version,
        });
      }
    } catch {
      // Ignore read errors
    }
  }

  // Check package.json for volta
  const packageJsonPath = join(cwd, "package.json");
  if (existsSync(packageJsonPath)) {
    try {
      const content = readFileSync(packageJsonPath, "utf-8");
      const version = parsePackageJsonContent(content);
      if (version) {
        pins.push({
          tool: "volta",
          fileName: "package.json",
          pinnedVersion: version,
        });
      }
    } catch {
      // Ignore read errors
    }
  }

  return pins;
}

/**
 * Get the current active Node.js version.
 * Returns the version without the 'v' prefix.
 */
export function getActiveNodeVersion(): string {
  // process.version includes the 'v' prefix, e.g., "v22.0.0"
  return process.version.replace(/^v/, "");
}

/**
 * Compare detected pins with active runtime and return mismatches.
 * Compares major version numbers.
 */
export function detectRuntimeMismatches(cwd: string): RuntimeMismatch[] {
  const pins = detectRuntimePins(cwd);
  const activeVersion = getActiveNodeVersion();
  const activeMajor = extractMajorVersion(activeVersion);

  const mismatches: RuntimeMismatch[] = [];

  for (const pin of pins) {
    const pinnedMajor = extractMajorVersion(pin.pinnedVersion);

    // Compare major versions
    if (pinnedMajor !== activeMajor) {
      mismatches.push({
        tool: pin.tool,
        pinnedFile: pin.fileName,
        pinnedVersion: pin.pinnedVersion,
        activeVersion,
      });
    }
  }

  return mismatches;
}
