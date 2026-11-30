import type { Metadata } from "next";
import { BRAND } from "@/brand";
import { SubjectAddress } from "@/components/Address";
import page from "@/components/Page.module.css";
import { PageHead } from "@/components/PageHead";
import { StaticPanel } from "@/components/Panel";
import { CHECKED_ON, DEVNET_USDC_MINT, DIFFERENCES, SOL_FAUCET, USDC_FAUCET, WALLETS } from "@/content/devnet-help";
import { formatDay } from "@/format";
import styles from "./page.module.css";

export const metadata: Metadata = { title: "Devnet help" };

/**
 * Devnet help (docs/spec/pipescope-screens.md, "Fees and Devnet help"): four parts, from
 * src/content/devnet-help.ts, as cards since #264: the wallets' steps across the page, each wallet a
 * field set into its card, then devnet SOL, devnet USDC and what is different on devnet side by side.
 */
export default function DevnetHelp() {
  return (
    <article className={page.page}>
      <PageHead
        title="Devnet help"
        lead={`${BRAND.name} runs on Solana's devnet, where tokens are free and have no value. ${BRAND.name} has no faucet of its own; the faucets named here were checked on ${formatDay(CHECKED_ON)}.`}
      />
      <div className={`${page.grid} ${page.even}`}>
        <div className={page.wide}>
          <StaticPanel title="Point your wallet at devnet">
            <div className={styles.wallets}>
              {WALLETS.map((wallet) => (
                <div key={wallet.name} className={styles.wallet}>
                  <h3>{wallet.name}</h3>
                  <ol className={page.list}>
                    {wallet.steps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                </div>
              ))}
            </div>
          </StaticPanel>
        </div>

        <StaticPanel title="Get devnet SOL">
          <p>
            Ask <a href={SOL_FAUCET.href}>{SOL_FAUCET.label}</a> for devnet SOL with your wallet&apos;s address. Solana&apos;s command-line airdrop is closed on
            devnet, so the web faucet is the way.
          </p>
        </StaticPanel>

        <StaticPanel title="Get devnet USDC">
          <p>
            Ask <a href={USDC_FAUCET.href}>{USDC_FAUCET.label}</a> for USDC on Solana Devnet. Devnet USDC is this mint:
          </p>
          <SubjectAddress address={DEVNET_USDC_MINT} />
        </StaticPanel>

        <StaticPanel title="What is different on devnet">
          <ul className={page.list}>
            {DIFFERENCES.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </StaticPanel>
      </div>
    </article>
  );
}
