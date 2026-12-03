import type {
  EnvironmentId,
  ProviderInstanceId,
  ServerProvider,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";

import { useNowMinute } from "../../hooks/useNowMinute";
import { ContextBreakdownCard, ModelQuotaDetailCard } from "./ComposerTelemetryStrip";
import { useQuotaAccountSelection } from "./quotaAccountPreference";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  resolveModelQuotaState,
  resolveQuotaAccountScopeKey,
  type TurnTelemetrySnapshot,
} from "./turnTelemetry";

export interface ThreadDetailsUsageInput {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly activeModel?: string | null | undefined;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly latestTurn?: TurnTelemetrySnapshot | null | undefined;
  readonly sessionCacheHitPercent?: number | null | undefined;
  readonly sessionCacheTurnCount?: number | undefined;
  readonly turnCount?: number | undefined;
  readonly toolCallCount?: number | undefined;
  readonly skillCount?: number | undefined;
  readonly onCompactContext?: (() => void) | undefined;
  readonly compactDisabled?: boolean | undefined;
  readonly onRefreshQuota?: (() => void) | undefined;
  readonly isRefreshingQuota?: boolean | undefined;
}

/** Model-granular subscription fuel instruments or API-endpoint notice for the active thread. */
export function ThreadDetailsUsage({
  environmentId,
  providerInstanceId,
  activeModel,
  providers,
  sources,
  onRefreshQuota,
  isRefreshingQuota = false,
}: Pick<
  ThreadDetailsUsageInput,
  | "environmentId"
  | "providerInstanceId"
  | "activeModel"
  | "providers"
  | "sources"
  | "onRefreshQuota"
  | "isRefreshingQuota"
>) {
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const accountScopeKey = resolveQuotaAccountScopeKey({
    environmentId,
    providerInstanceId,
    providers,
    activeModel,
  });
  const [selectedAccountKey, setSelectedAccountKey] = useQuotaAccountSelection(accountScopeKey);
  const quota = resolveModelQuotaState({
    providerInstanceId,
    providers,
    sources,
    activeModel,
    preferredAccountKey: selectedAccountKey,
    now,
  });
  if (quota.kind === "none") return null;

  return (
    <ThreadDetailsSection
      headingId="thread-details-usage-heading"
      title="Usage limits"
      showHeading={false}
    >
      <div className="px-2.5 py-0.5" data-thread-details-telemetry="usage">
        <ModelQuotaDetailCard
          quota={quota}
          now={now}
          onRefreshQuota={onRefreshQuota}
          isRefreshingQuota={isRefreshingQuota}
          onSelectAccount={setSelectedAccountKey}
        />
      </div>
    </ThreadDetailsSection>
  );
}

/** Claude Desktop-style segmented context window breakdown in the thread details sidebar. */
export function ThreadDetailsContext({
  usage,
  latestTurn = null,
  sessionCacheHitPercent = null,
  sessionCacheTurnCount = 0,
  turnCount = 0,
  toolCallCount = 0,
  skillCount = 0,
  onCompactContext,
  compactDisabled = false,
}: {
  readonly usage: ContextWindowSnapshot;
  readonly latestTurn?: TurnTelemetrySnapshot | null | undefined;
  readonly sessionCacheHitPercent?: number | null | undefined;
  readonly sessionCacheTurnCount?: number | undefined;
  readonly turnCount?: number | undefined;
  readonly toolCallCount?: number | undefined;
  readonly skillCount?: number | undefined;
  readonly onCompactContext?: (() => void) | undefined;
  readonly compactDisabled?: boolean | undefined;
}) {
  return (
    <ThreadDetailsSection
      headingId="thread-details-context-heading"
      title="Context"
      showHeading={false}
    >
      <div className="px-2.5 py-0.5" data-thread-details-telemetry="context">
        <ContextBreakdownCard
          usage={usage}
          latestTurn={latestTurn}
          sessionCacheHitPercent={sessionCacheHitPercent}
          sessionCacheTurnCount={sessionCacheTurnCount}
          turnCount={turnCount}
          toolCallCount={toolCallCount}
          skillCount={skillCount}
          onCompactContext={onCompactContext}
          compactDisabled={compactDisabled}
        />
      </div>
    </ThreadDetailsSection>
  );
}
