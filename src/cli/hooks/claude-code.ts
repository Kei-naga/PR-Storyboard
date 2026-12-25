import { z } from "zod";
import type { FinishedCommand } from "./pr-create.js";

const PostToolUseSchema = z.object({
  tool_input: z.object({ command: z.string() }),
  cwd: z.string().optional(),
});

/** Reads the PostToolUse input of Claude Code's shell tools; undefined for anything else. */
export function readPostToolUse(
  stdin: string,
  projectDir: string | undefined,
  fallbackCwd: string,
): FinishedCommand | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(stdin);
  } catch {
    return undefined;
  }
  const input = PostToolUseSchema.safeParse(raw).data;
  if (input === undefined) return undefined;
  return {
    commandLine: input.tool_input.command,
    cwd: input.cwd ?? projectDir ?? fallbackCwd,
    ...(projectDir !== undefined ? { projectDir } : {}),
  };
}

/** The PostToolUse output that adds `context` to what the agent reads next. */
export function postToolUseContext(context: string): string {
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: context },
  });
}
