"use client";

// One read of a market's state per page, shared by everything on it that shows that state: a product's
// panel, its own forms and Actions, which asks the product which forms the market closes (#250). One
// fetch answers everyone asking at the same moment, a refresh reads again (after a transaction of the
// panel, its forms or Actions confirms), and a read that fails after one that worked keeps what is shown.
// Only the panel reads on arrival (`owner`), so a page never reads, polls or listens twice.
import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { Market } from "terminal-api/contract";
import type { Loaded } from "@/components/Panel";

type Entry<T> = { state: Loaded<T>; listeners: Set<() => void>; reading: Promise<void> | null; market: Market | null };

export type SharedRead<T> = {
  /** The latest read of the market; the owner, the product's panel, reads it again on arrival. */
  useRead: (market: Market, owner?: boolean) => { state: Loaded<T>; retry: () => void };
  /** Reads the market again, once for everyone on the page asking at the same moment. */
  read: (market: Market) => Promise<void>;
  /** Reads the market again, if this page has read it before: after one of its transactions confirms. */
  refresh: (market: string) => void;
  /** What a market's read holds now. */
  current: (market: string) => Loaded<T>;
};

const LOADING = { status: "loading" } as const;

export function sharedRead<T>(fetch: (market: Market) => Promise<T>): SharedRead<T> {
  const entries = new Map<string, Entry<T>>();
  const entryOf = (address: string): Entry<T> => {
    let entry = entries.get(address);
    if (!entry) {
      entry = { state: LOADING, listeners: new Set(), reading: null, market: null };
      entries.set(address, entry);
    }
    return entry;
  };

  const read = (market: Market): Promise<void> => {
    const entry = entryOf(market.address);
    entry.market = market;
    if (entry.reading) return entry.reading;
    const publish = (state: Loaded<T>) => {
      entry.state = state;
      for (const listener of entry.listeners) listener();
    };
    entry.reading = fetch(market)
      .then(
        (data) => publish({ status: "loaded", data }),
        (e: unknown) => {
          if (entry.state.status !== "loaded") publish({ status: "failed", message: e instanceof Error ? e.message : String(e) });
        },
      )
      .finally(() => {
        entry.reading = null;
      });
    return entry.reading;
  };

  const refresh = (address: string) => {
    const market = entries.get(address)?.market;
    if (market) void read(market);
  };

  const useRead = (market: Market, owner = false) => {
    const retry = useCallback(() => void read(market), [market]);
    const subscribe = useCallback(
      (listener: () => void) => {
        const entry = entryOf(market.address);
        entry.market = market;
        entry.listeners.add(listener);
        return () => void entry.listeners.delete(listener);
      },
      [market],
    );
    const state = useSyncExternalStore(subscribe, () => entryOf(market.address).state, () => LOADING);
    useEffect(() => {
      if (owner) retry();
    }, [owner, retry]);
    return { state, retry };
  };

  return { useRead, read, refresh, current: (address) => entries.get(address)?.state ?? LOADING };
}
