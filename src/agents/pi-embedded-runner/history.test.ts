import type { AgentMessage } from "@mariozechner/pi-agent-core";
import { describe, expect, it } from "vitest";

import { collapseRepeatedToolFailures } from "./history.js";

// Helper to build an assistant message with a tool call
function assistantToolCall(toolName: string, id = "tc1"): AgentMessage {
  return {
    role: "assistant",
    content: [{ type: "toolCall", id, name: toolName, arguments: "{}" }],
  } as unknown as AgentMessage;
}

// Helper to build a tool result message (error)
function toolResultError(text: string, id = "tc1"): AgentMessage {
  return {
    role: "toolResult",
    id,
    isError: true,
    content: [{ type: "text", text }],
  } as unknown as AgentMessage;
}

// Helper to build a tool result message (success)
function toolResultOk(text: string, id = "tc1"): AgentMessage {
  return {
    role: "toolResult",
    id,
    isError: false,
    content: [{ type: "text", text }],
  } as unknown as AgentMessage;
}

// Helper for a plain user message
function userMessage(text: string): AgentMessage {
  return {
    role: "user",
    content: [{ type: "text", text }],
  } as unknown as AgentMessage;
}

// Helper for a plain assistant text message
function assistantText(text: string): AgentMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
  } as unknown as AgentMessage;
}

describe("collapseRepeatedToolFailures", () => {
  it("returns messages unchanged when fewer than 4", () => {
    const msgs = [userMessage("hi"), assistantText("hello")];
    expect(collapseRepeatedToolFailures(msgs)).toBe(msgs);
  });

  it("returns messages unchanged when no repeated failures", () => {
    const msgs = [
      userMessage("search for AI trends"),
      assistantToolCall("web_search", "tc1"),
      toolResultError("missing API key", "tc1"),
      assistantText("Sorry, I need an API key."),
    ];
    expect(collapseRepeatedToolFailures(msgs)).toBe(msgs);
  });

  it("collapses consecutive identical tool failures to first occurrence", () => {
    const msgs = [
      userMessage("search for AI trends"),
      assistantToolCall("web_search", "tc1"),
      toolResultError("missing API key", "tc1"),
      assistantToolCall("web_search", "tc2"),
      toolResultError("missing API key", "tc2"),
      assistantToolCall("web_search", "tc3"),
      toolResultError("missing API key", "tc3"),
    ];
    const result = collapseRepeatedToolFailures(msgs);
    // Should keep: user msg + first assistant+toolResult pair only
    expect(result).toHaveLength(3);
    expect(result[0]).toBe(msgs[0]); // user message
    expect(result[1]).toBe(msgs[1]); // first assistant tool call
    expect(result[2]).toBe(msgs[2]); // first tool result error
  });

  it("collapses same-error failures even when separated by successful calls", () => {
    const msgs = [
      userMessage("do something"),
      assistantToolCall("web_search", "tc1"),
      toolResultError("missing API key", "tc1"),
      assistantToolCall("read", "tc2"),
      toolResultOk("file content here", "tc2"),
      assistantToolCall("web_search", "tc3"),
      toolResultError("missing API key", "tc3"),
    ];
    const result = collapseRepeatedToolFailures(msgs);
    // The two web_search failures have the same signature, so the second is removed.
    // Kept: user + first web_search pair + read pair = 5
    expect(result).toHaveLength(5);
    expect(result[0]).toBe(msgs[0]); // user
    expect(result[1]).toBe(msgs[1]); // first web_search call
    expect(result[2]).toBe(msgs[2]); // first web_search error
    expect(result[3]).toBe(msgs[3]); // read call (success)
    expect(result[4]).toBe(msgs[4]); // read result (success)
  });

  it("collapses only consecutive failures, preserving surrounding messages", () => {
    const msgs = [
      userMessage("hello"),
      assistantText("Hi there!"),
      userMessage("search for AI"),
      assistantToolCall("web_search", "tc1"),
      toolResultError("error: unauthorized", "tc1"),
      assistantToolCall("web_search", "tc2"),
      toolResultError("error: unauthorized", "tc2"),
      assistantToolCall("web_search", "tc3"),
      toolResultError("error: unauthorized", "tc3"),
      assistantText("Search is unavailable."),
    ];
    const result = collapseRepeatedToolFailures(msgs);
    expect(result).toHaveLength(6);
    expect(result[0]).toBe(msgs[0]); // hello
    expect(result[1]).toBe(msgs[1]); // Hi there!
    expect(result[2]).toBe(msgs[2]); // search for AI
    expect(result[3]).toBe(msgs[3]); // first web_search call
    expect(result[4]).toBe(msgs[4]); // first error
    expect(result[5]).toBe(msgs[9]); // Search is unavailable.
  });

  it("handles multiple different tool failures independently", () => {
    const msgs = [
      userMessage("do things"),
      assistantToolCall("web_search", "tc1"),
      toolResultError("missing API key", "tc1"),
      assistantToolCall("web_search", "tc2"),
      toolResultError("missing API key", "tc2"),
      assistantToolCall("notion_save", "tc3"),
      toolResultError("not configured", "tc3"),
      assistantToolCall("notion_save", "tc4"),
      toolResultError("not configured", "tc4"),
    ];
    const result = collapseRepeatedToolFailures(msgs);
    // Both runs collapsed: keep first of each
    expect(result).toHaveLength(5);
    expect(result[0]).toBe(msgs[0]); // user
    expect(result[1]).toBe(msgs[1]); // first web_search
    expect(result[2]).toBe(msgs[2]); // first web_search error
    expect(result[3]).toBe(msgs[5]); // first notion_save
    expect(result[4]).toBe(msgs[6]); // first notion_save error
  });

  it("does not collapse failures with different error messages", () => {
    const msgs = [
      userMessage("search"),
      assistantToolCall("web_search", "tc1"),
      toolResultError("missing API key", "tc1"),
      assistantToolCall("web_search", "tc2"),
      toolResultError("rate limit exceeded", "tc2"),
    ];
    const result = collapseRepeatedToolFailures(msgs);
    // Different errors, no collapse
    expect(result).toHaveLength(5);
  });

  it("detects errors by keyword even without isError flag", () => {
    const msgs = [
      userMessage("search"),
      assistantToolCall("web_search", "tc1"),
      // isError is false but text contains "error"
      {
        role: "toolResult",
        id: "tc1",
        isError: false,
        content: [{ type: "text", text: '{"status":"error","message":"failed to connect"}' }],
      } as unknown as AgentMessage,
      assistantToolCall("web_search", "tc2"),
      {
        role: "toolResult",
        id: "tc2",
        isError: false,
        content: [{ type: "text", text: '{"status":"error","message":"failed to connect"}' }],
      } as unknown as AgentMessage,
    ];
    const result = collapseRepeatedToolFailures(msgs);
    expect(result).toHaveLength(3);
  });
});
