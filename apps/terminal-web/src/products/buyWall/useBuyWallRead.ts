"use client";

// One read of a buy wall market for its panel and its forms (#57): the market's state, its token's mint,
// the Clock sysvar, whose time the cap decay allowance and the staking stream are brought up to, the
// market's stake pool and, with a wallet connected, that wallet's stake position (#327), at one slot,
// through the API's one-slot read (`GET /v1/markets/{market}/state`, PIPESCOPE-146), read again every
// BUY_WALL_REFRESH_MS, after the market's trades arrive in its live room, when a form's transaction
// confirms (`refreshBuyWall`) and when the connected wallet changes. The panel reads; its forms and
// Actions share each read without reading, polling or listening again (#250).
import { useEffect, useMemo, useRef } from "react";
import { MarketRead, type Market } from "terminal-api/contract";
import { CLOCK_SYSVAR, splTokenAtaAddress, stakePoolAddress, stakePositionAddress } from "terminal-api/products/buy-wall";
import { getFromApi } from "@/api";
import type { Loaded } from "@/components/Panel";
import { useWallet } from "@/components/wallet/WalletProvider";
import { LIVE_ROOMS, useLiveRoom } from "@/live";
import { sharedRead } from "../sharedRead";
import { BUY_WALL_REFRESH_MS, BUY_WALL_TRADE_PAUSE_MS } from "./config";

const WRAPPED_SOL = "So11111111111111111111111111111111111111112";

/** The market's token: its one mint that is not wrapped SOL (docs/spec/pool4-for-solana.md, Shape). */
export const tokenOf = (market: Market) => market.mints.find((m) => m.mint !== WRAPPED_SOL)?.mint ?? market.base_mint;

/**
 * A read of a buy wall market, and the wallet it was made for, whose stake position is its fifth account
 * and its associated token account for the token its sixth; null when none was connected.
 */
export type BuyWallRead = MarketRead & { viewer: string | null };
/** What is read: the market, for the connected wallet. */
type Target = { address: string; market: Market; viewer: string | null };

/**
 * The accounts a read of `market` names beside its state: the token's mint, the Clock and the stake pool,
 * then for `viewer` its stake position and its associated token account for the token under SPL Token,
 * which `claim` and `unstake` refuse to pay once it belongs to another wallet (#363). A Token-2022
 * token's associated token accounts can never change owner, so that one is read only to be passed over.
 */
export async function buyWallReadAccounts(market: Market, viewer: string | null): Promise<string[]> {
  const token = tokenOf(market);
  const pool = await stakePoolAddress(market.market_state);
  return [token, CLOCK_SYSVAR, pool, ...(viewer ? [await stakePositionAddress(market.market_state, viewer), await splTokenAtaAddress(viewer, token)] : [])];
}

/** The market's read for `viewer` (`buyWallReadAccounts`). */
async function readFor({ market, viewer }: Target): Promise<BuyWallRead> {
  const named = await buyWallReadAccounts(market, viewer);
  const read = await getFromApi(`/v1/markets/${encodeURIComponent(market.address)}/state?accounts=${named.join(",")}`, MarketRead);
  return { ...read, viewer };
}

/** The one read of each buy wall market on a page (../sharedRead), made again when the wallet changes. */
const buyWallRead = sharedRead(readFor, (a, b) => a.viewer === b.viewer);

/** Reads the market again for its panel, its forms and Actions: after one of their transactions confirms. */
export const refreshBuyWall = buyWallRead.refresh;

/** The market for the connected wallet, the same object while neither changes. */
function useTarget(market: Market): Target {
  const { account } = useWallet();
  const viewer = account?.address ?? null;
  return useMemo(() => ({ address: market.address, market, viewer }), [market, viewer]);
}

/**
 * The latest read of a buy wall market, without reading it: for the forms and Actions, beside the
 * panel, which reads it (`useBuyWallRead`), so a page never reads, polls or listens twice (#250).
 */
export function useBuyWallState(market: Market): { state: Loaded<BuyWallRead>; retry: () => void } {
  return buyWallRead.useRead(useTarget(market));
}

/** The latest read of a buy wall market, read on arrival, every BUY_WALL_REFRESH_MS while the page is in view, after its trades and when the wallet changes: the panel's. */
export function useBuyWallRead(market: Market): { state: Loaded<BuyWallRead>; retry: () => void } {
  const { state, retry: again } = buyWallRead.useRead(useTarget(market), true);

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
