/** Tokens the client already knows a Solo spent: its goal's count, or its workflow's total. */
export function duetSoloTokens(input: {
  readonly thread?: {
    readonly goal?: { readonly tokensUsed?: number | undefined } | null | undefined;
  } | null;
  readonly subagent?:
    | { readonly workflow?: { readonly totalTokens?: number | undefined } | undefined }
    | null
    | undefined;
}): number | null {
  return input.thread?.goal?.tokensUsed ?? input.subagent?.workflow?.totalTokens ?? null;
}
