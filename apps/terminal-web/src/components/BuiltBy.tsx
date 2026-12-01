import { BUILT_BY } from "@/brand";
import styles from "./BuiltBy.module.css";

/**
 * The credit at the top of every page (#295, PIPESCOPE-265): who built Aviary, linking to their X
 * profile in a new tab that gets no handle back to this one (`rel="noopener"`).
 */
export function BuiltBy() {
  return (
    <a className={styles.credit} href={BUILT_BY.url} target="_blank" rel="noopener">
      Built by <span className={styles.handle}>{BUILT_BY.handle}</span>
    </a>
  );
}
