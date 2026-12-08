// Sniper Tax Launch in Aviary (#306): a strategy not ours, whose create form Aviary reads from its
// metadata and whose settings account sets what each new pool records. Its layout is its published
// source's (MajocoReborn/pipeline-sniper-tax-strategy at 9d454a0, programs/sniper-tax/src/state.rs),
// which the deployed program's bytes match (apps/terminal-web/src/content/strategyCards.ts cites it).
export const SNIPER_TAX = {
  /** Sniper Tax Launch's program on devnet: the strategy every Sniper Tax market names. */
  program: "EZwLuZ8mSiBoeKtbHwQK4kxCqqj4JuureT1kHpTK3i6b",
  /** Its settings account's seed, `["config"]` under the program. */
  configSeed: "config",
  /** Its settings account, `ProtocolConfig`: Anchor's discriminator, `sha256("account:ProtocolConfig")[..8]`, its size and its fields' offsets. */
  config: { discriminator: [207, 91, 250, 28, 152, 179, 215, 209], size: 147, protocolTaxShareBps: 72, launchFeeLamports: 74 },
} as const;
