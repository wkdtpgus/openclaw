import type { AgentMessage } from "@mariozechner/pi-agent-core";

import type { OpenClawConfig } from "../../config/config.js";

const THREAD_SUFFIX_REGEX = /^(.*)(?::(?:thread|topic):\d+)$/i;

function stripThreadSuffix(value: string): string {
  const match = value.match(THREAD_SUFFIX_REGEX);
  return match?.[1] ?? value;
}

/**
 * Limits conversation history to the last N user turns (and their associated
 * assistant responses). This reduces token usage for long-running DM sessions.
 */
export function limitHistoryTurns(
  messages: AgentMessage[],
  limit: number | undefined,
): AgentMessage[] {
  if (!limit || limit <= 0 || messages.length === 0) {
    return messages;
  }

  let userCount = 0;
  let lastUserIndex = messages.length;

  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      userCount++;
      if (userCount > limit) {
        return messages.slice(lastUserIndex);
      }
      lastUserIndex = i;
    }
  }
  return messages;
}

/**
 * Collapse consecutive repeated tool failures in session history.
 *
 * When a tool fails with the same error multiple times (e.g. missing API key),
 * the history accumulates assistant→toolResult→assistant→toolResult… chains that
 * all say the same thing. The LLM sees this and continues the pattern, creating
 * a repetition loop. This function keeps only the first occurrence of each
 * consecutive duplicate failure so the LLM gets a clear signal to stop.
 */
export function collapseRepeatedToolFailures(messages: AgentMessage[]): AgentMessage[] {
  if (messages.length < 4) {
    return messages;
  }

  type ToolFailureSig = {
    toolName: string;
    errorText: string;
    assistantIdx: number;
    resultIdx: number;
  };

  const failures: ToolFailureSig[] = [];
  for (let i = 0; i < messages.length - 1; i++) {
    const msg = messages[i];
    const next = messages[i + 1];
    if (msg.role !== "assistant" || next.role !== "toolResult") {
      continue;
    }

    // next is a ToolResultMessage: { role: "toolResult", isError, content: (TextContent|ImageContent)[] }
    const isError = Boolean((next as unknown as { isError?: boolean }).isError);
    const resultContent = Array.isArray(next.content) ? next.content : [];
    const errorText = resultContent
      .filter(
        (b): b is { type: "text"; text: string } =>
          b != null && typeof b === "object" && "type" in b && b.type === "text",
      )
      .map((b) => b.text)
      .join("")
      .trim();

    // Detect error: explicit isError flag, or content containing common error keywords
    const looksLikeError =
      isError ||
      /\berror\b|missing.*key|api.key|not.configured|failed|unauthorized/i.test(errorText);
    if (!looksLikeError) {
      continue;
    }

    // Extract tool name from assistant content blocks (ToolCall has type:"toolCall", name:string)
    const assistantContent = Array.isArray(msg.content) ? msg.content : [];
    const toolCallBlock = assistantContent.find(
      (b) => b != null && typeof b === "object" && "type" in b && b.type === "toolCall",
    );
    const toolName =
      toolCallBlock && "name" in toolCallBlock ? String(toolCallBlock.name) : "unknown";

    failures.push({ toolName, errorText, assistantIdx: i, resultIdx: i + 1 });
  }

  if (failures.length < 2) {
    return messages;
  }

  // Find consecutive runs of identical tool+error signatures
  const indicesToRemove = new Set<number>();
  let runStart = 0;
  while (runStart < failures.length) {
    let runEnd = runStart + 1;
    const sig = `${failures[runStart].toolName}::${failures[runStart].errorText}`;
    while (runEnd < failures.length) {
      const nextSig = `${failures[runEnd].toolName}::${failures[runEnd].errorText}`;
      if (nextSig !== sig) {
        break;
      }
      runEnd++;
    }

    if (runEnd - runStart >= 2) {
      // Keep the first failure, remove the rest (both assistant + toolResult messages)
      for (let j = runStart + 1; j < runEnd; j++) {
        indicesToRemove.add(failures[j].assistantIdx);
        indicesToRemove.add(failures[j].resultIdx);
      }
    }

    runStart = runEnd;
  }

  if (indicesToRemove.size === 0) {
    return messages;
  }

  return messages.filter((_, idx) => !indicesToRemove.has(idx));
}

/**
 * Extract provider + user ID from a session key and look up dmHistoryLimit.
 * Supports per-DM overrides and provider defaults.
 */
export function getDmHistoryLimitFromSessionKey(
  sessionKey: string | undefined,
  config: OpenClawConfig | undefined,
): number | undefined {
  if (!sessionKey || !config) {
    return undefined;
  }

  const parts = sessionKey.split(":").filter(Boolean);
  const providerParts = parts.length >= 3 && parts[0] === "agent" ? parts.slice(2) : parts;

  const provider = providerParts[0]?.toLowerCase();
  if (!provider) {
    return undefined;
  }

  const kind = providerParts[1]?.toLowerCase();
  const userIdRaw = providerParts.slice(2).join(":");
  const userId = stripThreadSuffix(userIdRaw);
  if (kind !== "dm") {
    return undefined;
  }

  const getLimit = (
    providerConfig:
      | {
          dmHistoryLimit?: number;
          dms?: Record<string, { historyLimit?: number }>;
        }
      | undefined,
  ): number | undefined => {
    if (!providerConfig) {
      return undefined;
    }
    if (userId && providerConfig.dms?.[userId]?.historyLimit !== undefined) {
      return providerConfig.dms[userId].historyLimit;
    }
    return providerConfig.dmHistoryLimit;
  };

  const resolveProviderConfig = (
    cfg: OpenClawConfig | undefined,
    providerId: string,
  ): { dmHistoryLimit?: number; dms?: Record<string, { historyLimit?: number }> } | undefined => {
    const channels = cfg?.channels;
    if (!channels || typeof channels !== "object") {
      return undefined;
    }
    const entry = (channels as Record<string, unknown>)[providerId];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return undefined;
    }
    return entry as { dmHistoryLimit?: number; dms?: Record<string, { historyLimit?: number }> };
  };

  return getLimit(resolveProviderConfig(config, provider));
}
