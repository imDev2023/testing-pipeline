// Written by tests/terminal-e2e/src/guide-screenshots.spec.ts (`pnpm --filter terminal-e2e guide:screenshots`); do not edit.
// The size, in CSS pixels, of each step's screenshot in public/guide/, whose files hold twice the pixels.
export const GUIDE_SHOTS: Readonly<Record<string, Readonly<Record<"light" | "dark", { width: number; height: number }>>>> = {
  "wallet": { light: { width: 720, height: 173 }, dark: { width: 720, height: 173 } },
  "browse": { light: { width: 1374, height: 506 }, dark: { width: 1374, height: 506 } },
  "canary": { light: { width: 578, height: 494 }, dark: { width: 578, height: 494 } },
  "canary-fail": { light: { width: 578, height: 373 }, dark: { width: 578, height: 373 } },
  "trade": { light: { width: 388, height: 775 }, dark: { width: 388, height: 775 } },
  "create": { light: { width: 936, height: 560 }, dark: { width: 936, height: 560 } },
  "keeper": { light: { width: 578, height: 587 }, dark: { width: 578, height: 587 } },
  "wallet-page": { light: { width: 936, height: 528 }, dark: { width: 936, height: 528 } },
};
