# SynthesizeSubtasks

Synthesizes results from multiple completed sub-sessions to help the orchestrator detect conflicts, overlapping edits, and remaining work.

## When to use

Invoke this tool after multiple sub-sessions complete to synthesize their results. Pass the `output_file` paths returned by each Task tool call.

## What it does

- Reads output file transcripts from completed sub-sessions
- Parses task result headers (contains key=value pairs like `owned_files=...`, `acceptance_criteria=[...]`, `subagent_type=...`)

## What it detects

- **Files touched**: Extracts file paths mentioned in each transcript
- **Overlapping edits**: Identifies when multiple transcripts reference the same file paths
- **Owned files conflicts**: Reports overlaps when `owned_files` metadata was provided
- **Acceptance criteria**: Aggregates any `acceptance_criteria` from headers

## Output

Returns a formatted synthesis report with:
- Per-subagent summary of files touched
- List of potential conflicts (files edited by multiple subagents)
- Aggregated acceptance criteria from all sub-sessions

## Important

This tool is plumbing, not judgment. It reports findings but does not decide what to do about conflicts. The orchestrator agent makes decisions based on the synthesis report.
