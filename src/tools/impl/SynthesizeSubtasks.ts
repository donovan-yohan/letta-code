/**
 * SynthesizeSubtasks tool implementation
 *
 * Synthesizes results from multiple completed sub-sessions to help the orchestrator
 * detect conflicts, overlapping edits, and remaining work.
 */

import { existsSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { getBackgroundOutputDir } from "./process_manager.js";
import { validateRequiredParams } from "./validation.js";

interface SynthesizeSubtasksArgs {
  output_files: string[];
}

interface ParsedTaskMetadata {
  subagentType: string;
  subagentId: string;
  agentId?: string;
  conversationId?: string;
  status: string;
  ownedFiles: string[];
  acceptanceCriteria: string[];
}

interface SubsessionReport {
  outputFile: string;
  metadata: ParsedTaskMetadata | null;
  touchedFiles: Set<string>;
  errors: string[];
}

/** Maximum bytes to read from a single transcript file (1 MB). */
const MAX_TRANSCRIPT_BYTES = 1_024 * 1_024;

/**
 * Run a global regex against content and yield all matches.
 * Avoids the while-assign pattern that triggers biome lint rules.
 */
function* matchAll(regex: RegExp, content: string): Generator<RegExpExecArray> {
  regex.lastIndex = 0;
  let match: RegExpExecArray | null = regex.exec(content);
  while (match !== null) {
    yield match;
    match = regex.exec(content);
  }
}

/**
 * Validate that a file path is within the background output directory
 * (or a similar temp directory) to prevent arbitrary filesystem reads.
 */
function validateOutputFilePath(filePath: string): string | null {
  if (!isAbsolute(filePath)) {
    return "Path must be absolute.";
  }

  const allowedDir = getBackgroundOutputDir();
  const resolved = resolve(filePath);

  if (!resolved.startsWith(allowedDir)) {
    return `Path must be within the background output directory (${allowedDir}).`;
  }

  return null;
}

/**
 * Normalize a file path: if relative, resolve against USER_CWD.
 * Returns the absolute path.
 */
function normalizeFilePath(filePath: string, cwd: string): string {
  if (isAbsolute(filePath)) {
    return filePath;
  }
  return resolve(cwd, filePath);
}

/**
 * Parse a task result header line to extract metadata.
 *
 * Header format (from Task.ts buildTaskResultHeader):
 * `subagent_type=X subagent_id=Y subagent_status=Z agent_id=A conversation_id=C ...`
 */
function parseHeaderLine(headerLine: string): ParsedTaskMetadata | null {
  const metadata: ParsedTaskMetadata = {
    subagentType: "",
    subagentId: "",
    status: "",
    ownedFiles: [],
    acceptanceCriteria: [],
  };

  const keyValueRegex =
    /(\w+)=(?:"([^"]*)"|'([^']*)'|([^\s[\]]+)|\[([^\]]*)\])/g;

  for (const match of matchAll(keyValueRegex, headerLine)) {
    const key = match[1];
    const value = match[2] ?? match[3] ?? match[4] ?? "";

    switch (key) {
      case "subagent_type":
        metadata.subagentType = value;
        break;
      case "subagent_id":
        metadata.subagentId = value;
        break;
      case "subagent_status":
        metadata.status = value;
        break;
      case "agent_id":
        metadata.agentId = value || undefined;
        break;
      case "conversation_id":
        metadata.conversationId = value || undefined;
        break;
      case "owned_files":
        metadata.ownedFiles = value
          .split(",")
          .map((f) => f.trim())
          .filter(Boolean);
        break;
      case "acceptance_criteria":
        if (match[5]) {
          try {
            metadata.acceptanceCriteria = JSON.parse(`[${match[5]}]`);
          } catch {
            metadata.acceptanceCriteria = match[5]
              .split(",")
              .map((c) => c.trim())
              .filter(Boolean);
          }
        }
        break;
    }
  }

  if (!metadata.subagentType && !metadata.subagentId) {
    return null;
  }

  return metadata;
}

/**
 * Extract file paths mentioned in the transcript content.
 * Accepts both absolute and relative paths (normalized against cwd).
 */
function extractTouchedFiles(content: string, cwd: string): Set<string> {
  const touchedFiles = new Set<string>();

  const addIfValid = (rawPath: string | undefined) => {
    if (!rawPath) return;
    const normalized = normalizeFilePath(rawPath, cwd);
    // Skip obviously non-file paths (no extension, no directory separator)
    if (!normalized.includes("/") && !normalized.includes(".")) return;
    touchedFiles.add(normalized);
  };

  for (const match of matchAll(/file_path[=:]\s*"([^"]+)"/g, content)) {
    addIfValid(match[1]);
  }

  for (const match of matchAll(/Edit.*?on\s+([/\w.-]+)/gi, content)) {
    addIfValid(match[1]);
  }

  for (const match of matchAll(/Write.*?to\s+([/\w.-]+)/gi, content)) {
    addIfValid(match[1]);
  }

  for (const match of matchAll(
    /(?:modified|edited|created|updated|touched)[s]?\s*(?:files?)?[s]?\s*:\s*([/\w.-]+)/gi,
    content,
  )) {
    addIfValid(match[1]);
  }

  return touchedFiles;
}

/**
 * Parse a transcript file and extract metadata and touched files.
 */
function parseTranscript(
  filePath: string,
  cwd: string,
): {
  metadata: ParsedTaskMetadata | null;
  touchedFiles: Set<string>;
  errors: string[];
} {
  const errors: string[] = [];

  if (!existsSync(filePath)) {
    return {
      metadata: null,
      touchedFiles: new Set(),
      errors: [`Output file not found: ${filePath}`],
    };
  }

  // Size-bound the read to prevent memory spikes
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(filePath);
  } catch {
    return {
      metadata: null,
      touchedFiles: new Set(),
      errors: [`Cannot stat file ${filePath}`],
    };
  }

  if (stat.size > MAX_TRANSCRIPT_BYTES) {
    errors.push(
      `File too large (${stat.size} bytes, max ${MAX_TRANSCRIPT_BYTES}). Truncating.`,
    );
  }

  let content: string;
  try {
    // Read up to MAX_TRANSCRIPT_BYTES
    const fd = require("node:fs").openSync(filePath, "r");
    const buf = Buffer.alloc(Math.min(stat.size, MAX_TRANSCRIPT_BYTES));
    require("node:fs").readSync(fd, buf, 0, buf.length, 0);
    require("node:fs").closeSync(fd);
    content = buf.toString("utf-8");
  } catch (e) {
    const errorMessage = e instanceof Error ? e.message : String(e);
    return {
      metadata: null,
      touchedFiles: new Set(),
      errors: [`Failed to read file ${filePath}: ${errorMessage}`],
    };
  }

  let metadata: ParsedTaskMetadata | null = null;

  const lines = content.split("\n");

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("[")) {
      continue;
    }

    if (
      trimmed.includes("subagent_type=") ||
      trimmed.includes("subagent_id=")
    ) {
      const parsed = parseHeaderLine(trimmed);
      if (parsed) {
        metadata = parsed;
        break;
      }
    }
  }

  const touchedFiles = extractTouchedFiles(content, cwd);

  return { metadata, touchedFiles, errors };
}

/**
 * Format the synthesis report as a human-readable string.
 */
function formatSynthesisReport(reports: SubsessionReport[]): string {
  const sections: string[] = ["# Sub-session Synthesis Report\n"];

  sections.push("## Per-subagent Summary\n");

  for (const report of reports) {
    const { outputFile, metadata, touchedFiles, errors } = report;

    if (errors.length > 0) {
      sections.push(`### ${outputFile}\n`);
      sections.push(
        `**Errors:**\n${errors.map((e) => `- ${e}`).join("\n")}\n\n`,
      );
      continue;
    }

    if (!metadata) {
      sections.push(`### ${outputFile}\n`);
      sections.push(
        "**Warning:** Could not parse metadata from transcript.\n\n",
      );
      continue;
    }

    sections.push(`### ${metadata.subagentType} (${metadata.subagentId})\n`);
    sections.push(`- **Output file:** ${outputFile}\n`);
    sections.push(`- **Status:** ${metadata.status || "unknown"}\n`);

    if (metadata.agentId) {
      sections.push(`- **Agent ID:** ${metadata.agentId}\n`);
    }
    if (metadata.conversationId) {
      sections.push(`- **Conversation ID:** ${metadata.conversationId}\n`);
    }

    if (metadata.ownedFiles.length > 0) {
      sections.push(
        `- **Owned files (declared):**\n${metadata.ownedFiles.map((f) => `  - ${f}`).join("\n")}\n`,
      );
    }

    if (touchedFiles.size > 0) {
      sections.push(
        `- **Files touched (detected):**\n${Array.from(touchedFiles)
          .map((f) => `  - ${f}`)
          .join("\n")}\n`,
      );
    }

    if (metadata.acceptanceCriteria.length > 0) {
      sections.push(
        `- **Acceptance criteria:**\n${metadata.acceptanceCriteria.map((c) => `  - [ ] ${c}`).join("\n")}\n`,
      );
    }

    sections.push("\n");
  }

  // Conflict detection — skip reports with null metadata
  sections.push("## Conflict Analysis\n");

  const fileToSubagents = new Map<
    string,
    { subagentId: string; outputFile: string; owned: boolean }[]
  >();

  for (const report of reports) {
    if (!report.metadata) continue;

    for (const file of report.metadata.ownedFiles) {
      const entry = {
        subagentId: report.metadata.subagentId,
        outputFile: report.outputFile,
        owned: true,
      };
      const existing = fileToSubagents.get(file) || [];
      existing.push(entry);
      fileToSubagents.set(file, existing);
    }

    for (const file of report.touchedFiles) {
      const existing = fileToSubagents.get(file) || [];
      const alreadyOwned = existing.some((e) => e.owned);
      if (!alreadyOwned) {
        existing.push({
          subagentId: report.metadata.subagentId,
          outputFile: report.outputFile,
          owned: false,
        });
      }
      fileToSubagents.set(file, existing);
    }
  }

  const overlaps: {
    file: string;
    subagents: { subagentId: string; outputFile: string; owned: boolean }[];
  }[] = [];

  for (const [file, subagents] of fileToSubagents) {
    if (subagents.length > 1) {
      overlaps.push({ file, subagents });
    }
  }

  if (overlaps.length === 0) {
    sections.push("No overlapping file edits detected.\n\n");
  } else {
    sections.push("**Potential conflicts detected:**\n\n");
    for (const overlap of overlaps) {
      sections.push(`- **${overlap.file}**\n`);
      for (const s of overlap.subagents) {
        const ownedTag = s.owned
          ? " (declared as owned)"
          : " (detected from transcript)";
        sections.push(`  - ${s.subagentId}${ownedTag}\n`);
      }
      sections.push("\n");
    }
  }

  // Aggregate acceptance criteria — skip null metadata
  sections.push("## Aggregated Acceptance Criteria\n");

  const allCriteria: { criterion: string; subagentId: string }[] = [];

  for (const report of reports) {
    if (!report.metadata) continue;
    for (const criterion of report.metadata.acceptanceCriteria) {
      allCriteria.push({ criterion, subagentId: report.metadata.subagentId });
    }
  }

  if (allCriteria.length === 0) {
    sections.push("No acceptance criteria declared.\n");
  } else {
    for (const { criterion, subagentId } of allCriteria) {
      sections.push(`- [ ] ${criterion} (_${subagentId}_)\n`);
    }
  }

  // Summary statistics
  sections.push("\n## Summary Statistics\n");
  sections.push(`- **Total sub-sessions analyzed:** ${reports.length}\n`);

  const successfulReports = reports.filter(
    (r) =>
      r.metadata?.status === "success" || r.metadata?.status === "completed",
  );
  const failedReports = reports.filter(
    (r) =>
      r.errors.length > 0 ||
      r.metadata?.status === "error" ||
      r.metadata === null,
  );

  sections.push(`- **Successful:** ${successfulReports.length}\n`);
  sections.push(`- **Failed or unparseable:** ${failedReports.length}\n`);
  sections.push(`- **Files with potential conflicts:** ${overlaps.length}\n`);
  sections.push(`- **Total acceptance criteria:** ${allCriteria.length}\n`);

  return sections.join("");
}

/**
 * SynthesizeSubtasks - synthesizes results from multiple completed sub-sessions.
 *
 * Reads output file transcripts from completed sub-sessions and produces a synthesis
 * report that identifies overlapping file edits, potential conflicts, and remaining
 * acceptance criteria.
 */
export async function synthesize_subtasks(
  args: SynthesizeSubtasksArgs,
): Promise<string> {
  validateRequiredParams(args, ["output_files"], "SynthesizeSubtasks");

  const { output_files } = args;

  if (!Array.isArray(output_files) || output_files.length === 0) {
    return "Error: output_files must be a non-empty array of file paths.";
  }

  const cwd = process.env.USER_CWD || process.cwd();
  const reports: SubsessionReport[] = [];

  for (const outputFile of output_files) {
    // Validate path is within allowed directory
    const validationError = validateOutputFilePath(outputFile);
    if (validationError) {
      reports.push({
        outputFile,
        metadata: null,
        touchedFiles: new Set(),
        errors: [`Invalid output file path: ${validationError}`],
      });
      continue;
    }

    const { metadata, touchedFiles, errors } = parseTranscript(outputFile, cwd);
    reports.push({
      outputFile,
      metadata,
      touchedFiles,
      errors,
    });
  }

  return formatSynthesisReport(reports);
}
