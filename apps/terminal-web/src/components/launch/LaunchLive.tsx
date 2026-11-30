"use client";

// A curve market page's one read of its launch (#274): `GET /v1/markets/{market}/launch`, read again every
// LAUNCH_REFRESH_MS while the page is open, so a launch that graduates or starts refunding while it is
// open moves there, with its new market linked, without a reload; shared by the head's chip and the
// Launch tab. A read that fails after one that worked keeps what is shown.
import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from "react";
import { MarketLaunch, type LaunchSummary, type Market } from "terminal-api/contract";
import { getFromApi } from "@/api";
import { LAUNCH_REFRESH_MS } from "@/config";
import { useLoad, type Loaded } from "../Panel";

type Live = { state: Loaded<MarketLaunch>; retry: () => void };

const LaunchRead = createContext<Live | null>(null);

/** The page's launch read; null outside a curve market's page. */
export const useLaunch = (): Live | null => useContext(LaunchRead);

export function LaunchLive({ market, children }: { market: Market; children: ReactNode }) {
  const load = useCallback((signal: AbortSignal) => getFromApi(`/v1/markets/${market.address}/launch`, MarketLaunch, { signal }), [market.address]);
  const { state, retry, refresh } = useLoad(load);
  useEffect(() => {
    const timer = setInterval(refresh, LAUNCH_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  const live = useMemo(() => ({ state, retry }), [state, retry]);
  return <LaunchRead.Provider value={live}>{children}</LaunchRead.Provider>;
}

/** The launch as a row would say it: from the page's latest read once it has one, else from the market as the page was drawn. */
export function useLaunchSummary(market: Market): LaunchSummary | null {
  const live = useLaunch();
  if (live?.state.status !== "loaded") return market.launch;
  const l = live.state.data.launch;
  return l && { kind: l.kind, stage: l.stage, progress_ppm: l.progress_ppm, graduated_market: l.graduated_market };
}
