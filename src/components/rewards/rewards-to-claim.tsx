"use client";

import { useCallback, useState } from "react";
import { Commerce7RewardsClient } from "@/components/rewards/commerce7-rewards-client";
import { ShopifyRewardsClient } from "@/components/rewards/shopify-rewards-client";
import {
  shouldShowEmptyRewards,
  type RewardSourceState,
} from "@/lib/rewards-empty-state";

const UNRESOLVED: RewardSourceState = { resolved: false, count: 0, hadError: false };

/**
 * Both reward sources side by side. Each keeps its own load, error and Retry;
 * this wrapper owns the single "no rewards" message shown once both have
 * resolved with nothing to claim and no error.
 */
export function RewardsToClaim({ userKey }: { userKey: string }) {
  const [shopify, setShopify] = useState<RewardSourceState>(UNRESOLVED);
  const [commerce7, setCommerce7] = useState<RewardSourceState>(UNRESOLVED);
  const onShopifyResolved = useCallback((count: number, hadError: boolean) => {
    setShopify({ resolved: true, count, hadError });
  }, []);
  const onCommerce7Resolved = useCallback((count: number, hadError: boolean) => {
    setCommerce7({ resolved: true, count, hadError });
  }, []);

  return (
    <>
      <ShopifyRewardsClient onResolved={onShopifyResolved} hideEmptyState />
      <Commerce7RewardsClient
        key={userKey}
        showErrors
        showPoints={false}
        onResolved={onCommerce7Resolved}
        hideEmptyState
      />
      {shouldShowEmptyRewards([shopify, commerce7]) ? (
        <p className="rounded-2xl border border-dashed border-edge/15 bg-inset/20 p-5 text-sm text-copy-65">
          No rewards to claim right now.
        </p>
      ) : null}
    </>
  );
}
