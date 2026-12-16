// Written by tests/terminal-e2e/src/guide-screenshots.spec.ts (`pnpm --filter terminal-e2e guide:screenshots`); do not edit.
// The size, in CSS pixels, of each step's screenshot in public/guide/, whose files hold twice the pixels.
export const GUIDE_SHOTS: Readonly<Record<string, Readonly<Record<"light" | "dark", { width: number; height: number }>>>> = {
  "wallet": { light: { width: 720, height: 198 }, dark: { width: 720, height: 198 } },
  "browse": { light: { width: 1374, height: 364 }, dark: { width: 1374, height: 364 } },
  "canary": { light: { width: 774, height: 453 }, dark: { width: 774, height: 453 } },
  "canary-fail": { light: { width: 774, height: 354 }, dark: { width: 774, height: 354 } },
  "trade": { light: { width: 400, height: 785 }, dark: { width: 400, height: 785 } },
  "create": { light: { width: 936, height: 560 }, dark: { width: 936, height: 560 } },
  "keeper": { light: { width: 774, height: 499 }, dark: { width: 774, height: 499 } },
  "wallet-page": { light: { width: 936, height: 560 }, dark: { width: 936, height: 560 } },
};
