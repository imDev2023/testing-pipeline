// Small line icons drawn in the text's colour (#264): beside a chip's word, never instead of it.
const frame = { width: 14, height: 14, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** Code that can be replaced: two arrows turning. */
export const UpgradeIcon = () => (
  <svg {...frame}>
    <path d="M13 6.5A5 5 0 0 0 4.2 4.2L3 5.5" />
    <path d="M3 2.5v3h3" />
    <path d="M3 9.5a5 5 0 0 0 8.8 2.3l1.2-1.3" />
    <path d="M13 13.5v-3h-3" />
  </svg>
);

/** Code nobody can replace: a closed lock. */
export const LockIcon = () => (
  <svg {...frame}>
    <rect x="3" y="7" width="10" height="7" rx="1.5" />
    <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
  </svg>
);

/** A document checked against Pipeline's rules: a shield. */
export const ShieldIcon = () => (
  <svg {...frame}>
    <path d="M8 1.8 13 3.6v4.1c0 3.1-2.1 5.4-5 6.5-2.9-1.1-5-3.4-5-6.5V3.6Z" />
  </svg>
);
