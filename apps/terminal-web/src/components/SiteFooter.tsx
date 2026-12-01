import Link from "next/link";
import { BRAND } from "@/brand";
import { ROUTES } from "@/routes";
import type { ThemeChoice } from "@/theme";
import styles from "./SiteFooter.module.css";
import { ThemeControl } from "./ThemeControl";

/**
 * The footer of every page (docs/spec/pipescope-screens.md, "On every page"): the devnet line and the
 * links (Fees, Devnet help, the keeper page, PIPESCOPE-97, and the public API page, #276) on one side,
 * the theme control on the other. The legend of "Who is speaking" left it in #295 (PIPESCOPE-65,
 * changed 2026-12-01); the styles it named stay. The official Telegram bot and channel join once the
 * API names them.
 */
export function SiteFooter({ theme }: { theme: ThemeChoice }) {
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
          </nav>
        </div>
        <ThemeControl initial={theme} />
      </div>
    </footer>
  );
}
