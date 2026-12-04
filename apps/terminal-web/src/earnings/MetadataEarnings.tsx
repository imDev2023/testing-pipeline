"use client";

// "What your settings earn" on the metadata create forms of the strategies not ours whose create forms
// take fee parameters (#306; docs/spec/pipescope-screens.md, "What your settings earn"; PIPESCOPE-272):
// Counterflow and Sniper Tax Launch, keyed by program. Each reads its fee arguments as the form reads
// them (./formArgs); a strategy not keyed here gets no panel.
import { isAddress } from "@solana/kit";
import { useEffect, useState, type ComponentType } from "react";
import { SniperTaxCreate } from "terminal-api/contract";
import { COUNTERFLOW } from "terminal-api/counterflow";
import { SNIPER_TAX } from "terminal-api/sniper-tax";
import { getFromApi } from "@/api";
import { formatInteger } from "@/format";
import forms from "@/components/forms/Forms.module.css";
import type { FormFields } from "@/components/forms/useFormFields";
import { ShortAddress } from "@/components/ShortAddress";
import { EarningsPanel, type EarningsSettings } from "./EarningsPanel";
import { formAddress, formIntegers } from "./formArgs";
import { counterflowModel, sniperTaxModel } from "./models";

type Props = { program: string; fields: FormFields };

/** The quote mint the form names in `input`, once a whole address is typed there. */
const typedMint = (fields: FormFields, input: string) => {
  const typed = (fields.inputs[input] ?? "").trim();
  return isAddress(typed) ? typed : null;
};

const percent = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;
const wallet = (address: string | null) => (address ? <ShortAddress address={address} /> : "Its wallet is not entered yet");

/** Counterflow: its pool fee, on the quote side of every leg, for the market's fee recipient. */
export function counterflowEarnings(fields: Pick<FormFields, "readings">): EarningsSettings {
  const read = formIntegers(fields, ["fee_bps"]);
  if ("missing" in read) return read;
  return { model: counterflowModel({ feeBps: read.values.fee_bps }), receivers: [{ key: "recipient", name: "Pool fee", to: wallet(formAddress(fields, "fee_recipient")) }] };
}

function CounterflowEarnings({ program, fields }: Props) {
  return <EarningsPanel program={program} quote={typedMint(fields, "quote_mint")} settings={counterflowEarnings(fields)} lines={["Counterflow's pool fee is the same on a trade of BEAR, its third token, as on a trade of X."]} />;
}

/** Sniper Tax Launch: its buy tax at the end rate, split between the creator and the protocol at the share a pool created now records. */
export function sniperTaxEarnings(fields: Pick<FormFields, "readings">, protocolShareBps: number | null): EarningsSettings {
  const read = formIntegers(fields, ["tax_start_bps", "tax_end_bps", "tax_duration_secs"]);
  if ("missing" in read) return read;
  if (protocolShareBps === null) return { missing: "Reading the protocol's share of the tax from Sniper Tax Launch's settings." };
  const { tax_start_bps: startBps, tax_end_bps: endBps, tax_duration_secs: durationSecs } = read.values;
  return {
    model: sniperTaxModel({ startBps, endBps, durationSecs, protocolShareBps }),
    receivers: [
      { key: "creator", name: "Creator's share of the tax", to: wallet(formAddress(fields, "creator")) },
      { key: "protocol", name: `Protocol's share of the tax, ${percent(protocolShareBps)}`, to: "Sniper Tax Launch's treasury" },
    ],
  };
}

function SniperTaxEarnings({ program, fields }: Props) {
  const [share, setShare] = useState<{ bps: number } | { failed: true } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    getFromApi("/v1/sniper-tax/create", SniperTaxCreate, { signal: controller.signal }).then(
      (create) => setShare({ bps: create.protocol_tax_share_bps }),
      () => !controller.signal.aborted && setShare({ failed: true }),
    );
    return () => controller.abort();
  }, [attempt]);
  if (share && "failed" in share) {
    const again = (
      <span className={forms.control} role="alert">
        <span>Sniper Tax Launch&apos;s settings could not be read, so the protocol&apos;s share of the tax is not known.</span>
        <button
          type="button"
          onClick={() => {
            setShare(null);
            setAttempt((n) => n + 1);
          }}
        >
          Read them again
        </button>
      </span>
    );
    return <EarningsPanel program={program} quote={typedMint(fields, "quote_mint")} settings={{ missing: "The protocol's share of the tax is not known." }} lines={[again]} />;
  }
  const settings = sniperTaxEarnings(fields, share ? share.bps : null);
  const read = formIntegers(fields, ["tax_start_bps", "tax_end_bps", "tax_duration_secs"]);
  const lines =
    "values" in read
      ? [
          `Each buy's tax starts at ${percent(read.values.tax_start_bps)} and falls in a straight line to ${percent(read.values.tax_end_bps)} over the first ${formatInteger(read.values.tax_duration_secs)} seconds after launch; the figures are at ${percent(read.values.tax_end_bps)}, which every buy pays after that. Sales and the creator's own trades pay no tax.`,
        ]
      : [];
  return <EarningsPanel program={program} quote={typedMint(fields, "quote_mint")} settings={settings} lines={lines} />;
}

/** The strategies not ours whose metadata create forms Aviary works out, by program. */
export const METADATA_EARNINGS: Readonly<Record<string, ComponentType<Props>>> = {
  [COUNTERFLOW.program]: CounterflowEarnings,
  [SNIPER_TAX.program]: SniperTaxEarnings,
};
