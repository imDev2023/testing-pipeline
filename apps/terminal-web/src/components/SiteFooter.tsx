import Link from "next/link";
import { BRAND } from "@/brand";
import { SINGLE_USE_TEXT } from "@/content/singleUse";
import { ROUTES } from "@/routes";
import type { ThemeChoice } from "@/theme";
import type { ReactNode } from "react";
import styles from "./SiteFooter.module.css";
import { ThemeControl } from "./ThemeControl";

/**
 * The footer of every page (docs/spec/pipescope-screens.md, "On every page"): the devnet line and the
 * links (Fees, Devnet help, the keeper page, PIPESCOPE-97, the public API page, #276, and the single-use
 * AMM offering page, #339, SINGLE-13) on one side,
 * the theme control on the other. The legend of "Who is speaking" left it in #295 (PIPESCOPE-65,
 * changed 2026-12-01); the styles it named stay. The official Telegram bot and channel (`telegram`,
 * ./TelegramOfficial) are named under the links once the API names their handles, and not before
 * (#130, PIPESCOPE-84), so the site and the bot's profile each prove the other (docs/spec/pipescope-telegram.md, "Safety against impersonation").
 */
export function SiteFooter({ theme, telegram }: { theme: ThemeChoice; telegram: ReactNode }) {
  return (
    <footer className={styles.footer}>
      <div className={styles.inner}>
        <div className={styles.about}>
          <p className={styles.devnet}>
            Devnet only. {BRAND.name} never holds your keys: every transaction is signed in your own wallet, after a simulation you see first.
          </p>
          <nav className={styles.links} aria-label="About">
            <Link href={ROUTES.fees}>Fees</Link>
            <Link href={ROUTES.devnetHelp}>Devnet help</Link>
            <Link href={ROUTES.keeper}>Keeper</Link>
            <Link href={ROUTES.api}>API</Link>
            <Link href={ROUTES.singleUse}>{SINGLE_USE_TEXT.links.footer}</Link>
          </nav>
          {telegram}
        </div>
        <ThemeControl initial={theme} />
      </div>
    </footer>
  );
}
