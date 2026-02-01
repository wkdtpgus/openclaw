import type { AgentTool } from "@mariozechner/pi-agent-core";
import { describe, expect, it } from "vitest";

import { toToolDefinitions } from "./pi-tool-definition-adapter.js";

describe("pi tool definition adapter", () => {
  describe("disabledTools short-circuit", () => {
    it("returns error without executing when tool is disabled", async () => {
      let executed = false;
      const tool = {
        name: "web_search",
        label: "Web Search",
        description: "searches the web",
        parameters: {},
        execute: async () => {
          executed = true;
          return { text: "result" };
        },
      } satisfies AgentTool<unknown, unknown>;

      const disabledTools = new Set(["web_search"]);
      const defs = toToolDefinitions([tool], { disabledTools });
      const result = await defs[0].execute("call1", {}, undefined, undefined);

      expect(executed).toBe(false);
      expect(result.details).toMatchObject({
        status: "error",
        tool: "web_search",
      });
      expect(JSON.stringify(result.details)).toContain("temporarily unavailable");
    });

    it("executes normally when tool is not disabled", async () => {
      let executed = false;
      const tool = {
        name: "web_search",
        label: "Web Search",
        description: "searches the web",
        parameters: {},
        execute: async () => {
          executed = true;
          return { text: "result" };
        },
      } satisfies AgentTool<unknown, unknown>;

      const disabledTools = new Set(["other_tool"]);
      const defs = toToolDefinitions([tool], { disabledTools });
      await defs[0].execute("call1", {}, undefined, undefined);

      expect(executed).toBe(true);
    });

    it("reacts to live additions to disabledTools Set", async () => {
      let callCount = 0;
      const tool = {
        name: "web_search",
        label: "Web Search",
        description: "searches the web",
        parameters: {},
        execute: async () => {
          callCount++;
          return { text: "result" };
        },
      } satisfies AgentTool<unknown, unknown>;

      const disabledTools = new Set<string>();
      const defs = toToolDefinitions([tool], { disabledTools });

      // First call: tool not disabled, executes normally
      await defs[0].execute("call1", {}, undefined, undefined);
      expect(callCount).toBe(1);

      // Add to disabled set (simulating runtime detection)
      disabledTools.add("web_search");

      // Second call: tool now disabled, should not execute
      const result = await defs[0].execute("call2", {}, undefined, undefined);
      expect(callCount).toBe(1); // still 1
      expect(result.details).toMatchObject({ status: "error" });
    });

    it("uses normalized tool name for disabled check", async () => {
      let executed = false;
      const tool = {
        name: "bash",
        label: "Bash",
        description: "runs commands",
        parameters: {},
        execute: async () => {
          executed = true;
          return { text: "output" };
        },
      } satisfies AgentTool<unknown, unknown>;

      // "bash" normalizes to "exec"
      const disabledTools = new Set(["exec"]);
      const defs = toToolDefinitions([tool], { disabledTools });
      const result = await defs[0].execute("call1", {}, undefined, undefined);

      expect(executed).toBe(false);
      expect(result.details).toMatchObject({
        status: "error",
        tool: "exec",
      });
    });
  });

  it("wraps tool errors into a tool result", async () => {
    const tool = {
      name: "boom",
      label: "Boom",
      description: "throws",
      parameters: {},
      execute: async () => {
        throw new Error("nope");
      },
    } satisfies AgentTool<unknown, unknown>;

    const defs = toToolDefinitions([tool]);
    const result = await defs[0].execute("call1", {}, undefined, undefined);

    expect(result.details).toMatchObject({
      status: "error",
      tool: "boom",
    });
    expect(result.details).toMatchObject({ error: "nope" });
    expect(JSON.stringify(result.details)).not.toContain("\n    at ");
  });

  it("normalizes exec tool aliases in error results", async () => {
    const tool = {
      name: "bash",
      label: "Bash",
      description: "throws",
      parameters: {},
      execute: async () => {
        throw new Error("nope");
      },
    } satisfies AgentTool<unknown, unknown>;

    const defs = toToolDefinitions([tool]);
    const result = await defs[0].execute("call2", {}, undefined, undefined);

    expect(result.details).toMatchObject({
      status: "error",
      tool: "exec",
      error: "nope",
    });
  });
});
