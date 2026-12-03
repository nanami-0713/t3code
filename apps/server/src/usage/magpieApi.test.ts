import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  decodeMagpieQuotasEnvelope,
  extractMagpieQuotaCards,
  magpieQuotasToSourceAccounts,
  resolveMagpieQuotasUrl,
  resolveMagpieRefreshUrl,
} from "./magpieApi.ts";

const FALLBACK_AT = "2026-11-21T06:54:00.000Z";

it.effect("decodes Magpie OpenAI-style { object: 'list', data: [...] } envelopes", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeMagpieQuotasEnvelope({
      object: "list",
      data: [
        {
          provider: "zcode",
          name: "ZCode",
          plan: "GLM Coding Max",
          windows: [{ name: "5 hours", used: 4, remaining: 96 }],
        },
      ],
    });
    expect(extractMagpieQuotaCards(decoded)).toHaveLength(1);
  }),
);

it("resolves Magpie /v1/magpie/quotas?kept=1 URLs cleanly", () => {
  expect(resolveMagpieQuotasUrl("http://127.0.0.1:3425")).toBe(
    "http://127.0.0.1:3425/v1/magpie/quotas?kept=1",
  );
  expect(resolveMagpieQuotasUrl("http://127.0.0.1:3425/v1")).toBe(
    "http://127.0.0.1:3425/v1/magpie/quotas?kept=1",
  );
  expect(resolveMagpieQuotasUrl("http://127.0.0.1:3425/v1/magpie/quotas")).toBe(
    "http://127.0.0.1:3425/v1/magpie/quotas?kept=1",
  );
  expect(resolveMagpieQuotasUrl("file:///tmp/bad")).toBeNull();
  expect(resolveMagpieRefreshUrl("http://127.0.0.1:3425")).toBe(
    "http://127.0.0.1:3425/v1/magpie/quotas/refresh",
  );
  expect(resolveMagpieRefreshUrl("http://127.0.0.1:3425/v1/magpie/quotas")).toBe(
    "http://127.0.0.1:3425/v1/magpie/quotas/refresh",
  );
});

it("maps zcode, codex, and multi-pool antigravity Magpie cards while skipping text notices and balance-only cards", () => {
  const accounts = magpieQuotasToSourceAccounts(
    [
      {
        provider: "zcode",
        name: "ZCode",
        kind: "subscription",
        plan: "GLM Coding Max",
        readAt: "2026-11-21T14:53:27+08:00",
        windows: [
          {
            name: "5 hours",
            used: 3.74,
            remaining: 96.26,
            resetsAt: "2026-11-21T07:09:30.375Z",
            display: "1047 / 28000",
          },
          {
            name: "Weekly",
            used: 31.53,
            remaining: 68.47,
            resetsAt: "2026-11-23T14:33:38.984Z",
            display: "44145 / 140000",
          },
          {
            name: "ZCode gift plans (-Trial models) need ZCode's sign-in",
            used: 0,
            remaining: 100,
            text: true,
          },
        ],
      },
      {
        provider: "codex",
        name: "Codex",
        kind: "subscription",
        plan: "plus",
        readAt: "2026-11-21T14:53:59+08:00",
        windows: [
          { name: "5 hours", used: 0, remaining: 100, resetsAt: "2026-11-21T19:53:59+08:00" },
          { name: "7 days", used: 14, remaining: 86, resetsAt: "2026-11-24T12:27:15+08:00" },
        ],
      },
      {
        provider: "antigravity",
        name: "Antigravity",
        kind: "subscription",
        plan: "Google AI Pro",
        readAt: "2026-11-21T14:53:27+08:00",
        windows: [
          { name: "Gemini 4 Argon (High)", used: 57.06, pool: "Gemini 4 Argon" },
          { name: "Gemini 4 Argon (Low)", used: 57.06, pool: "Gemini 4 Argon" },
          {
            name: "Gemini 4 Argon · 7 days",
            used: 57.06,
            resetsAt: "2026-11-26T06:52:40Z",
            pool: "Gemini 4 Argon",
          },
          {
            name: "Gemini · 5 hours",
            used: 5.19,
            resetsAt: "2026-11-21T11:35:24Z",
            pool: "Gemini",
          },
          {
            name: "Gemini · 7 days",
            used: 71.04,
            resetsAt: "2026-11-26T06:52:38Z",
            pool: "Gemini",
          },
          {
            name: "Claude & GPT · 5 hours",
            used: 0,
            resetsAt: "2026-11-21T11:53:27Z",
            pool: "Claude & GPT",
          },
        ],
      },
      {
        provider: "deepseek",
        name: "DeepSeek",
        kind: "balance",
        balance: "¥5.55",
        windows: [],
      },
    ],
    FALLBACK_AT,
  );

  expect(accounts.map((account) => account.id)).toEqual(["zcode:0", "codex:0", "antigravity:0"]);

  const zcode = accounts[0]!;
  expect(zcode.displayName).toBe("ZCode");
  expect(zcode.plan).toBe("GLM Coding Max");
  expect(
    zcode.usageLimits.windows.map((window) => [
      window.id,
      window.kind,
      window.windowDurationMins,
      window.providerIds,
    ]),
  ).toEqual([
    ["zcode-5h", "session", 300, ["zcode"]],
    ["zcode-weekly", "weekly", 10_080, ["zcode"]],
  ]);

  const codex = accounts[1]!;
  expect(codex.driver).toBe("codex");
  expect(codex.plan).toBe("ChatGPT Plus");
  expect(codex.usageLimits.windows[0]?.resetsAt).toBe("2026-11-21T11:53:59.000Z");

  const ag = accounts[2]!;
  expect(ag.driver).toBe("antigravity");
  expect(ag.usageLimits.windows.map((window) => window.id)).toEqual([
    "3p-5h",
    "gemini-5h",
    "gemini-argon-weekly",
    "gemini-weekly",
  ]);
});

it("uses stable email-based IDs for multi-account cards and maps agy-cli to antigravity", () => {
  const accounts = magpieQuotasToSourceAccounts(
    [
      {
        provider: "antigravity",
        name: "Antigravity",
        user: "First@Example.com",
        plan: "Google AI Pro",
        windows: [{ name: "Gemini · 5 hours", used: 78, pool: "Gemini" }],
      },
      {
        provider: "agy-cli",
        name: "Antigravity (local agy CLI)",
        user: "second@example.com",
        plan: "Google AI Pro",
        windows: [{ name: "Gemini · 7 days", used: 4, pool: "Gemini" }],
      },
    ],
    FALLBACK_AT,
  );

  expect(accounts.map((account) => account.id)).toEqual([
    "antigravity:first@example.com",
    "agy-cli:second@example.com",
  ]);
  expect(accounts[0]?.email).toBe("First@Example.com");
  expect(accounts[1]?.driver).toBe("antigravity");
  expect(accounts[1]?.usageLimits.windows[0]?.id).toBe("gemini-weekly");
  expect(accounts[1]?.usageLimits.windows[0]?.providerIds).toEqual(["antigravity", "agy-cli"]);
});

it("keeps account IDs order-independent when same-email cards have distinct aliases", () => {
  const personal = {
    provider: "codex",
    name: "Codex",
    user: "dev@example.com",
    alias: "Personal",
    plan: "plus",
    windows: [{ name: "5 hours", used: 90 }],
  };
  const team = {
    provider: "codex",
    name: "Codex",
    user: "dev@example.com",
    alias: "Team",
    plan: "team",
    windows: [{ name: "5 hours", used: 15 }],
  };

  const forward = magpieQuotasToSourceAccounts([personal, team], FALLBACK_AT);
  const reversed = magpieQuotasToSourceAccounts([team, personal], FALLBACK_AT);

  expect(forward.map((account) => [account.displayName, account.id])).toEqual([
    ["Personal", "codex:dev@example.com:personal"],
    ["Team", "codex:dev@example.com:team"],
  ]);
  expect(reversed.map((account) => [account.displayName, account.id])).toEqual([
    ["Team", "codex:dev@example.com:team"],
    ["Personal", "codex:dev@example.com:personal"],
  ]);
});
