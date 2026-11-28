// Written by tests/terminal-e2e/src/guide-screenshots.spec.ts (`pnpm --filter terminal-e2e guide:screenshots`); do not edit.
// The size, in CSS pixels, of each step's screenshot in public/guide/, whose files hold twice the pixels.
export const GUIDE_SHOTS: Readonly<Record<string, Readonly<Record<"light" | "dark", { width: number; height: number }>>>> = {
  "wallet": { light: { width: 720, height: 169 }, dark: { width: 720, height: 169 } },
  "browse": { light: { width: 1174, height: 518 }, dark: { width: 1174, height: 518 } },
  "canary": { light: { width: 586, height: 450 }, dark: { width: 586, height: 450 } },
  "trade": { light: { width: 388, height: 752 }, dark: { width: 388, height: 752 } },
  "create": { light: { width: 936, height: 399 }, dark: { width: 936, height: 399 } },
  "keeper": { light: { width: 586, height: 570 }, dark: { width: 586, height: 570 } },
  "wallet-page": { light: { width: 936, height: 448 }, dark: { width: 936, height: 448 } },
};
