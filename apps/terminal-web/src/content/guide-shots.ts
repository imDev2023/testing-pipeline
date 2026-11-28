// Written by tests/terminal-e2e/src/guide-screenshots.spec.ts (`pnpm --filter terminal-e2e guide:screenshots`); do not edit.
// The size, in CSS pixels, of each step's screenshot in public/guide/, whose files hold twice the pixels.
export const GUIDE_SHOTS: Readonly<Record<string, Readonly<Record<"light" | "dark", { width: number; height: number }>>>> = {
  "wallet": { light: { width: 720, height: 173 }, dark: { width: 720, height: 173 } },
  "browse": { light: { width: 1374, height: 529 }, dark: { width: 1374, height: 529 } },
  "canary": { light: { width: 578, height: 495 }, dark: { width: 578, height: 495 } },
  "canary-fail": { light: { width: 578, height: 373 }, dark: { width: 578, height: 373 } },
  "trade": { light: { width: 388, height: 775 }, dark: { width: 388, height: 775 } },
  "create": { light: { width: 936, height: 429 }, dark: { width: 936, height: 429 } },
  "keeper": { light: { width: 578, height: 586 }, dark: { width: 578, height: 586 } },
  "wallet-page": { light: { width: 936, height: 527 }, dark: { width: 936, height: 527 } },
};
