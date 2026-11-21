import { describe, expect, it } from "vite-plus/test";
import { extractClaudeContextBreakdown } from "./ClaudeAdapterV2.ts";

describe("extractClaudeContextBreakdown", () => {
  it("normalizes SDKControlGetContextUsageResponse categories and resource counts", () => {
    const result = extractClaudeContextBreakdown({
      categories: [
        { id: "messages", name: "Messages", tokens: 105_100, color: "#3b82f6", kind: "used" },
        { id: "mcp_tools", name: "MCP tools", tokens: 8_000, color: "#f97316", kind: "used" },
        {
          id: "system_prompt",
          name: "System prompt",
          tokens: 7_800,
          color: "#10b981",
          kind: "used",
        },
        {
          id: "autocompact_buffer",
          name: "Autocompact buffer",
          tokens: 33_000,
          color: "#6b7280",
          kind: "buffer",
        },
        { id: "free_space", name: "Free space", tokens: 833_600, color: "#374151", kind: "free" },
        {
          id: "mcp_tools_deferred",
          name: "MCP tools (deferred)",
          tokens: 27_700,
          color: "#6b7280",
          isDeferred: true,
          kind: "deferred",
        },
      ],
      totalTokens: 133_400,
      maxTokens: 1_000_000,
      rawMaxTokens: 1_000_000,
      percentage: 13,
      gridRows: [],
      model: "claude-opus-4-6",
      isAutoCompactEnabled: true,
      apiUsage: null,
      memoryFiles: [
        { path: "CLAUDE.md", type: "Project", tokens: 500 },
        { path: "~/.claude/CLAUDE.md", type: "User", tokens: 373 },
      ],
      mcpTools: [{ name: "mcp__t3__status", serverName: "t3", tokens: 800 }],
      agents: [{ agentType: "research", source: "userSettings", tokens: 17 }],
      skills: {
        totalSkills: 5,
        includedSkills: 3,
        tokens: 4_300,
        skillFrontmatter: [],
      },
    });

    expect(result).toEqual({
      categories: [
        { id: "messages", name: "Messages", tokens: 105_100, kind: "used" },
        { id: "mcp_tools", name: "MCP tools", tokens: 8_000, kind: "used" },
        { id: "system_prompt", name: "System prompt", tokens: 7_800, kind: "used" },
        { id: "autocompact_buffer", name: "Autocompact buffer", tokens: 33_000, kind: "buffer" },
        { id: "free_space", name: "Free space", tokens: 833_600, kind: "free" },
        {
          id: "mcp_tools_deferred",
          name: "MCP tools (deferred)",
          tokens: 27_700,
          kind: "deferred",
        },
      ],
      mcpToolCount: 1,
      memoryFileCount: 2,
      customAgentCount: 1,
      skillCount: 3,
    });
  });

  it("returns undefined for null or empty responses", () => {
    expect(extractClaudeContextBreakdown(null)).toBeUndefined();
    expect(extractClaudeContextBreakdown(undefined)).toBeUndefined();
  });
});
