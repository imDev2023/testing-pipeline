"use client";

// One read of a market's state per page, shared by everything on it that shows that state: a product's
// panel, its own forms and Actions, which asks the product which forms the market closes (#250). One
// fetch answers everyone asking at the same moment, a refresh reads again (after a transaction of the
// panel, its forms or Actions confirms), and a read that fails after one that worked keeps what is shown.
// Only the panel reads on arrival (`owner`), so a page never reads, polls or listens twice.
import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { Market } from "terminal-api/contract";
import type { Loaded } from "@/components/Panel";

type Entry<T, K> = { state: Loaded<T>; listeners: Set<() => void>; reading: Promise<void> | null; readingFor: K | null; loadedFor: K | null; market: K | null };

/**
 * What a read is of: a market, keyed by its address, or a market with more that the read depends on
 * (the buy wall's names the connected wallet, whose stake it reads with the market, #327), whose
 * latest one a refresh reads again.
 */
type Target = { address: string };

export type SharedRead<T, K extends Target = Market> = {
  /** The latest read of the market; the owner, the product's panel, reads it again on arrival and whenever its target changes. */
  useRead: (market: K, owner?: boolean) => { state: Loaded<T>; retry: () => void };
  /** Reads the market again, once for everyone on the page asking at the same moment. */
  read: (market: K) => Promise<void>;
  /** Reads the market again, if this page has read it before: after one of its transactions confirms. */
  refresh: (market: string) => void;
  /** What a market's read holds now. */
  current: (market: string) => Loaded<T>;
};

const LOADING = { status: "loading" } as const;

/**
 * `sameRead` says whether a read under way for one target answers another of the same market: by
 * default every target of a market is the same read; the buy wall's differ by their wallet.
 */
export function sharedRead<T, K extends Target = Market>(fetch: (market: K) => Promise<T>, sameRead: (a: K, b: K) => boolean = () => true): SharedRead<T, K> {
  const entries = new Map<string, Entry<T, K>>();
  const entryOf = (address: string): Entry<T, K> => {
    let entry = entries.get(address);
    if (!entry) {
      entry = { state: LOADING, listeners: new Set(), reading: null, readingFor: null, loadedFor: null, market: null };
      entries.set(address, entry);
    }
    return entry;
  };

  const read = (market: K): Promise<void> => {
    const entry = entryOf(market.address);
    entry.market = market;
    // A read already under way answers everyone asking for the same target; one for another target (the
    // wallet changed) waits for it, then reads the latest target, unless that is what was just read.
    if (entry.reading) return sameRead(entry.readingFor!, market) ? entry.reading : entry.reading.then(() => catchUp(entry));
    entry.readingFor = market;
    const publish = (state: Loaded<T>, target: K | null) => {
      entry.state = state;
      entry.loadedFor = target;
      for (const listener of entry.listeners) listener();
    };
    entry.reading = fetch(market)
      .then(
        (data) => publish({ status: "loaded", data }, market),
        (e: unknown) => {
          // A failed read keeps what is shown, unless that was read for another target, which would pass for this one's.
          if (entry.state.status !== "loaded" || entry.loadedFor === null || !sameRead(entry.loadedFor, market)) publish({ status: "failed", message: e instanceof Error ? e.message : String(e) }, null);
        },
      )
      .finally(() => {
        entry.reading = null;
      });
    return entry.reading;
  };

  /** Reads the entry's latest target, if what is shown was read for another. */
  const catchUp = (entry: Entry<T, K>): Promise<void> => {
    const latest = entry.market!;
    if (entry.reading) return read(latest);
    return entry.loadedFor && sameRead(entry.loadedFor, latest) ? Promise.resolve() : read(latest);
  };

  const refresh = (address: string) => {
    const market = entries.get(address)?.market;
    if (market) void read(market);
  };

  const useRead = (market: K, owner = false) => {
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
