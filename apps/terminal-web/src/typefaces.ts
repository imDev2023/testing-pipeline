// Aviary's typefaces, the one place they are declared (PIPESCOPE-103): Archivo, the
// variable font with its width and weight axes, upright and italic; Literata; and JetBrains Mono, served
// from Aviary's own origin (src/fonts, cut by scripts/subset-fonts.py), so a page view calls no font service.
// theme.css's --font-sans, --font-serif and --font-code name them through the CSS variables below, which
// the root layout sets on <html>.
//
// How they load (#424, PIPESCOPE-336): every page preloads all four files from its <head>, and each is
// declared with font-display: optional, so a page's text is drawn in Aviary's fonts from its first paint
// or, when a font is not there within the browser's short block period (a slow first visit), in the
// fallback for that page view, and never moves when a font arrives. The fallback faces Next derives
// from Archivo and Literata take their metrics, so a page drawn in them looks close to the real thing.
// Next names each family after its constant here (and its fallback "<name> Fallback"), whatever a
// font-family declaration says, so the constants carry the typefaces' names: "Archivo" and "Literata",
// which the pages' computed styles show, and "JetBrainsMono".
import localFont from "next/font/local";

/** Archivo, upright and italic, its weights 100 to 900 and widths 62% to 125%: everything Aviary says. */
export const Archivo = localFont({
  src: [
    { path: "./fonts/archivo-upright.woff2", style: "normal" },
    { path: "./fonts/archivo-italic.woff2", style: "italic" },
  ],
  weight: "100 900",
  declarations: [{ prop: "font-stretch", value: "62% 125%" }],
  display: "optional",
  adjustFontFallback: "Arial",
  variable: "--typeface-archivo",
});

/** Literata: AI-written text. */
export const Literata = localFont({
  src: "./fonts/literata-upright.woff2",
  style: "normal",
  weight: "200 900",
  display: "optional",
  adjustFontFallback: "Times New Roman",
  variable: "--typeface-literata",
});

/** JetBrains Mono: an identifier shown as code. Its fallback is the device's own monospace, whose metrics no derived face would match. */
export const JetBrainsMono = localFont({
  src: "./fonts/jetbrains-mono.woff2",
  style: "normal",
  weight: "100 800",
  display: "optional",
  adjustFontFallback: false,
  variable: "--typeface-jetbrains-mono",
});

/** The classes that set the typefaces' CSS variables, for the root layout's <html>. */
export const TYPEFACE_VARIABLES = [Archivo.variable, Literata.variable, JetBrainsMono.variable].join(" ");
