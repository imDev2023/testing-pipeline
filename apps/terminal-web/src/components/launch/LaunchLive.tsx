"use client";

// A curve market page's one read of its launch (#274): `GET /v1/markets/{market}/launch`, read again
// every LAUNCH_REFRESH_MS while the page is shown and the launch can still change, so a launch that
// graduates or starts refunding while it is open moves there, with its new market linked, without a
// reload; shared by the head's chip and the Launch tab. A read that fails after one that worked keeps
// what is shown.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { MarketLaunch, type LaunchSummary, type Market } from "terminal-api/contract";
import { getFromApi } from "@/api";
import { LAUNCH_REFRESH_MS } from "@/config";
import { useLoad, type Loaded } from "../Panel";

type Live = { state: Loaded<MarketLaunch>; retry: () => void };

const LaunchRead = createContext<Live | null>(null);

/** The page's launch read; null outside a curve market's page. */
export const useLaunch = (): Live | null => useContext(LaunchRead);

/**
 * Whether a launch read can still change, so the page goes on reading it: not once it has graduated and
 * its new market has traded, refunds at a fixed rate, was cancelled, is stranded (#471), or cannot be read from a
 * layout or a source that will not change; redemptions alone move a fixed refund, which the next visit shows.
 */
export function canStillChange(read: MarketLaunch): boolean {
  if (!read.launch) return read.unreadable === "missing";
  const l = read.launch;
  if (l.stage === "graduated") return l.trading_since === null;
  if (l.stranded) return false;
  if (l.stage === "refunding") return !l.refund?.fixed;
  if (l.stage === "cancelled") return false;
  return true;
}

/** Whether the page is shown, following the document's visibility. */
function useVisible(): boolean {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const follow = () => setVisible(document.visibilityState !== "hidden");
    follow();
    document.addEventListener("visibilitychange", follow);
    return () => document.removeEventListener("visibilitychange", follow);
  }, []);
  return visible;
}

export function LaunchLive({ market, children }: { market: Market; children: ReactNode }) {
  const load = useCallback((signal: AbortSignal) => getFromApi(`/v1/markets/${market.address}/launch`, MarketLaunch, { signal }), [market.address]);
  const { state, retry, refresh } = useLoad(load);
  const visible = useVisible();
  // Every read counts against the reader's own limit (PIPESCOPE-90), so the page reads only while it is shown and the launch can still move.
  const moving = state.status !== "loaded" || canStillChange(state.data);
  useEffect(() => {
    if (!visible || !moving) return;
    const timer = setInterval(refresh, LAUNCH_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh, visible, moving]);
  const live = useMemo(() => ({ state, retry }), [state, retry]);
  return <LaunchRead.Provider value={live}>{children}</LaunchRead.Provider>;
}

/** The launch as a row would say it: from the page's latest read once it has one, else from the market as the page was drawn. */
export function useLaunchSummary(market: Market): LaunchSummary | null {
  const live = useLaunch();
  if (live?.state.status !== "loaded") return market.launch;
  const l = live.state.data.launch;
  return l && { kind: l.kind, stage: l.stage, stranded: l.stranded, progress_ppm: l.progress_ppm, graduated_market: l.graduated_market };
}
