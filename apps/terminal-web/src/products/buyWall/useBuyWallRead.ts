"use client";

// One read of a buy wall market for its panel and its forms (#57): the market's state, its token's mint
// and the Clock sysvar, whose time the cap decay allowance is brought up to, at one slot, through the API's one-slot read (`GET /v1/markets/{market}/state`, PIPESCOPE-146),
// read again every BUY_WALL_REFRESH_MS, after the market's trades arrive in its live room, and when a
// form's transaction confirms (`refreshBuyWall`). The panel reads; its forms and Actions share each read
// without reading, polling or listening again (#250).
import { useEffect, useRef } from "react";
import { MarketRead, type Market } from "terminal-api/contract";
import { CLOCK_SYSVAR } from "terminal-api/products/buy-wall";
import { getFromApi } from "@/api";
import type { Loaded } from "@/components/Panel";
import { LIVE_ROOMS, useLiveRoom } from "@/live";
import { sharedRead } from "../sharedRead";
import { BUY_WALL_REFRESH_MS, BUY_WALL_TRADE_PAUSE_MS } from "./config";

const WRAPPED_SOL = "So11111111111111111111111111111111111111112";

/** The market's token: its one mint that is not wrapped SOL (docs/spec/pool4-for-solana.md, Shape). */
export const tokenOf = (market: Market) => market.mints.find((m) => m.mint !== WRAPPED_SOL)?.mint ?? market.base_mint;

/** The one read of each buy wall market on a page (../sharedRead). */
const buyWallRead = sharedRead((market: Market) => getFromApi(`/v1/markets/${encodeURIComponent(market.address)}/state?accounts=${tokenOf(market)},${CLOCK_SYSVAR}`, MarketRead));

/** Reads the market again for its panel, its forms and Actions: after one of their transactions confirms. */
export const refreshBuyWall = buyWallRead.refresh;

/**
 * The latest read of a buy wall market, without reading it: for the forms and Actions, beside the
 * panel, which reads it (`useBuyWallRead`), so a page never reads, polls or listens twice (#250).
 */
export function useBuyWallState(market: Market): { state: Loaded<MarketRead>; retry: () => void } {
  return buyWallRead.useRead(market);
}

/** The latest read of a buy wall market, read on arrival, every BUY_WALL_REFRESH_MS while the page is in view, and after its trades: the panel's. */
export function useBuyWallRead(market: Market): { state: Loaded<MarketRead>; retry: () => void } {
  const { state, retry: again } = buyWallRead.useRead(market, true);

  useEffect(() => {
    const timer = setInterval(() => document.visibilityState === "visible" && again(), BUY_WALL_REFRESH_MS);
    return () => clearInterval(timer);
  }, [again]);

  // A trade changes the price, the cap and the ledgers: read again once a burst of trades has passed.
  const pause = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (pause.current && clearTimeout(pause.current)), []);
  useLiveRoom(LIVE_ROOMS.market(market.address), {
    onEvents: (events) => {
      if (!events.some((e) => e.type === "trade")) return;
      if (pause.current) clearTimeout(pause.current);
      pause.current = setTimeout(again, BUY_WALL_TRADE_PAUSE_MS);
    },
    onOpen: () => {},
  });

  return { state, retry: again };
}
