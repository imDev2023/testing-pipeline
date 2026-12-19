// Curve launches on devnet (#274; docs/spec/pipescope-launches.md): for every Pipeline UBC launch Pipeline's
// hosted devnet API gives a `graduation` object, Aviary's `GET /v1/markets/{market}/launch` says the same
// stage and figures, and both agree with the curve's own account read here, apart from Aviary's reader:
// its status, raise, threshold, deadline and completion at their offsets in UBC 1.2's `Curve`
// (pipeline-ubc 1b566a5), which 1.3 (ec69344) and 1.4 (aa953c9) keep unchanged but for 1.4's new last status, cancelled. The hosted API is a test oracle, never a source (ADR 0003). Devnet must hold a
// launch on its curve, one graduated and one refunding (tests/terminal-e2e/demo/ubc-launch.ts makes the
// first; the others are MetalLegBob's own).
import { address, createSolanaRpc, getBase64Encoder } from "@solana/kit";
import type { MarketLaunch } from "terminal-api/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalApi } from "./localApi";

const HOSTED = "https://pipeline-devnet.up.railway.app";
const UBC = "ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb";
const ready = Boolean(process.env.RPC_URL && process.env.TEST_DATABASE_URL);

type Graduation = {
  status: "awaiting_funds" | "trading" | "complete" | "graduated" | "refunding" | "cancelled";
  raised: string;
  threshold: string;
  opened_at: string | null;
  deadline_at: string | null;
  completed_at: string | null;
  graduated_at: string | null;
  graduation_closes_at: string | null;
  graduated_market: string | null;
  graduated_program: string | null;
  refunds_open: boolean;
  refund_quote: string;
  refund_tokens: string;
  redeemed: string;
  /** What a redemption pays now, before the first one too, or null where there is none to speak of. */
  refund_rate: { quote: string; tokens: string } | null;
};
type HostedMarket = { address: string; strategy_program: string; market_state: string; graduation: Graduation | null };

/** The curve account's own fields, read at their offsets in UBC 1.2's `Curve`. */
function curveFields(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const after = 538 + view.getUint32(534, true);
  const time = (at: number) => {
    const s = Number(view.getBigInt64(at, true));
    return s === 0 ? null : new Date(s * 1000).toISOString();
  };
  const opened = Number(view.getBigInt64(486, true));
  const deadline = Number(view.getBigInt64(494, true));
  return {
    status: ["awaiting-funds", "on-curve", "complete", "graduated", "refunding", "cancelled"][data[8]!],
    threshold: String(view.getBigUint64(298, true)),
    raised: String(view.getBigUint64(314, true)),
    // A deadline runs from when the curve opened: one that has not, or was cancelled before it did (1.4), has none.
    deadline_at: deadline > 0 && opened > 0 ? new Date((opened + deadline) * 1000).toISOString() : null,
    completed_at: time(after + 82),
    graduated_at: time(after + 90),
  };
}

/** The stage the hosted API's object implies. */
const hostedStage = (g: Graduation) =>
  g.status === "graduated" ? "graduated" : g.refunds_open ? "refunding" : g.status === "complete" ? "threshold-reached" : g.status === "awaiting_funds" ? "awaiting-funds" : g.status === "cancelled" ? "cancelled" : "on-curve";
const iso = (t: string | null) => (t === null ? null : new Date(t).toISOString());

describe.skipIf(!ready)("curve launches, as the hosted API and the curves' accounts have them (#274)", () => {
  const api = new LocalApi(8864);
  let hosted: HostedMarket[] = [];
  const ours = new Map<string, MarketLaunch>();
  beforeAll(async () => {
    await api.start();
    await api.reconcile();
    const listed = (await (await fetch(`${HOSTED}/v1/markets?limit=500&include_hidden=true`)).json()) as { markets: HostedMarket[] };
    hosted = listed.markets.filter((m) => m.strategy_program === UBC && m.graduation);
    for (const m of hosted) ours.set(m.address, await api.launch(m.address));
  });
  afterAll(() => api.dispose());

  it("has a launch on its curve, one graduated and one refunding on devnet", () => {
    const stages = new Set(hosted.map((m) => hostedStage(m.graduation!)));
    for (const stage of ["on-curve", "graduated", "refunding"]) expect(stages, `a ${stage} launch on devnet`).toContain(stage);
    console.log(hosted.map((m) => `${m.address} ${hostedStage(m.graduation!)}`).join("\n"));
  });

  it("says each launch's stage and figures as the hosted API's graduation object does", () => {
    for (const m of hosted) {
      const g = m.graduation!;
      const l = ours.get(m.address)!.launch;
      expect(l, m.address).not.toBeNull();
      expect({ market: m.address, stage: l!.stage, raised: l!.raised, target: l!.target, opened: l!.opened_at, deadline: l!.deadline_at, completed: l!.completed_at, graduated: l!.graduated_at, closes: l!.graduation_closes_at, into: l!.graduated_market, program: l!.graduated_program }).toEqual({
        market: m.address,
        stage: hostedStage(g),
        raised: g.raised,
        target: g.threshold,
        opened: iso(g.opened_at),
        // The hosted API counts an unopened curve's deadline from 1970 (a cancelled launch with a day's deadline says 2 January 1970); it has none.
        deadline: g.opened_at === null ? null : iso(g.deadline_at),
        completed: iso(g.completed_at),
        graduated: iso(g.graduated_at),
        closes: iso(g.graduation_closes_at),
        into: g.graduated_market,
        program: g.graduated_program,
      });
      if (g.status === "refunding") expect(l!.refund).toEqual({ quote: g.refund_quote, tokens: g.refund_tokens, redeemed: g.redeemed, fixed: true });
      // Before the first redemption, the rate it would fix: the quote raised after a deadline, the vault after a missed graduation (UBC 1.4, #457).
      else if (g.refunds_open) expect(l!.refund, m.address).toEqual({ ...g.refund_rate, redeemed: "0", fixed: false });
      else expect(l!.refund, m.address).toBeNull();
    }
  });

  it("says what each curve's own account holds", async () => {
    const rpc = createSolanaRpc(process.env.RPC_URL!);
    const { value } = await rpc.getMultipleAccounts(hosted.map((m) => address(m.market_state)), { encoding: "base64", commitment: "confirmed" }).send();
    hosted.forEach((m, i) => {
      const chain = curveFields(new Uint8Array(getBase64Encoder().encode(value[i]!.data[0])));
      const l = ours.get(m.address)!.launch!;
      expect({ market: m.address, status: l.status, threshold: l.target, raised: l.raised, deadline_at: l.deadline_at, completed_at: l.completed_at, graduated_at: l.graduated_at }).toEqual({ market: m.address, ...chain });
    });
  });
});
