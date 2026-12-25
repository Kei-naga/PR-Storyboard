function textsOf(result: unknown): Array<string> {
  const { content = [] } = result as { content?: Array<{ type: string; text?: string }> };
  return content.map(({ text }) => {
    if (text === undefined) throw new Error("Expected only text content in the MCP tool result");
    return text;
  });
}

/** The blocks of a tool result that we wrote ourselves. */
export function trustedTexts(result: unknown): Array<string> {
  return textsOf(result).filter((text) => !text.startsWith("<untrusted_pr_data>"));
}

/** The parsed content of the one block that holds what comes from the pull request. */
export function untrustedData(result: unknown) {
  const blocks = textsOf(result).filter((text) => text.startsWith("<untrusted_pr_data>"));
  const [, json] =
    /^<untrusted_pr_data>\n([^<>]*)\n<\/untrusted_pr_data>$/.exec(blocks[0] ?? "") ?? [];
  if (blocks.length !== 1 || json === undefined) {
    throw new Error("Expected exactly one closed <untrusted_pr_data> block");
  }
  return JSON.parse(json);
}
