import styles from "./BrandMark.module.css";

/**
 * Aviary's mark (#261): a canary in profile on a canary-yellow tile, beside the name in the header. Its
 * bird is drawn in the tile's navy, with the eye and the wing cut out in the tile's yellow.
 */
export function BrandMark() {
  return (
    <span className={styles.mark} aria-hidden="true" data-accent="">
      <svg viewBox="0 0 24 24" width={20} height={20} focusable="false">
        <g fill="currentColor">
          <circle cx="15" cy="8.2" r="4.7" />
          <path d="M19.2 6.4 23.2 8.2l-3.9 1.7z" />
          <path d="M10.6 10.1C6.2 11.2 3.4 14.9 3.4 19.4V21H11c4.9 0 8.6-3.6 8.6-8.3 0-.9-.1-1.7-.4-2.5-1.1 1.4-2.8 2.3-4.7 2.3-1.6 0-3-.9-3.9-2.4z" />
          <path d="M4.6 18.6.8 22.6h6.6z" />
        </g>
        <circle cx="16.3" cy="7.4" r="1.05" fill="var(--accent)" />
        <path d="M7.6 16.2c2.8.5 5.6-.5 7.3-2.8" fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    </span>
  );
}
