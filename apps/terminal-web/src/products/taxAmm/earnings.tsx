// The tax AMM's launch form's part in "What your settings earn" (#306; docs/spec/pipescope-screens.md,
// "What your settings earn"): its taxes and where they go, read with the launch form's own checks
// (./launch, readTaxes and readShares), as the calculator's fee model and its receivers, the suite
// share first as the whole split shows it (./SplitTable).
import { isAddress } from "@solana/kit";
import { BURN_SLOT, SUITE_SLOT, SUITE_TREASURY } from "tax-amm-scripts/client/index.ts";
import { ShortAddress } from "@/components/ShortAddress";
import { taxAmmModel } from "@/earnings/models";
import type { EarningsSettings, Receiver } from "@/earnings/EarningsPanel";
import { readShares, readTaxes, type LaunchValues } from "./launch";
import { partName } from "./SplitTable";

export function taxLaunchEarnings(values: LaunchValues): EarningsSettings {
  const taxes = readTaxes(values);
  if ("missing" in taxes) return taxes;
  const shared = readShares(values);
  if ("missing" in shared) return shared;
  const model = taxAmmModel({ taxedIn: values.taxedIn, buyTaxBps: taxes.rates.buy.rate, sellTaxBps: taxes.rates.sell.rate, recipients: shared.recipients, shares: shared.shares, burnShareBps: shared.burn });
  const receivers: Receiver[] = [
    { key: `slot-${SUITE_SLOT}`, name: partName({ who: "suite", slot: SUITE_SLOT }), to: <span>The suite&apos;s treasury, <ShortAddress address={SUITE_TREASURY} /></span> },
    ...shared.recipients.map((wallet, slot) => ({
      key: `slot-${slot}`,
      name: partName({ who: "recipient", slot }),
      to: isAddress(wallet.trim()) ? <ShortAddress address={wallet.trim()} /> : "Its wallet is not entered yet",
    })),
    ...(shared.burn > 0 ? [{ key: `slot-${BURN_SLOT}`, name: partName({ who: "burn", slot: BURN_SLOT }), to: "Burned, so nobody" }] : []),
  ];
  return { model, receivers };
}
