import type { Palette } from "./api";

/** Rice palette roles that map 1:1 onto Sift's CSS variables. */
const ROLES = ["bg", "surface", "overlay", "border", "fg", "muted", "accent", "accent2", "accent3"] as const;

/** Safe / review / danger keep their own hue so their meaning never depends on
 *  the wallpaper; only their lightness is adjusted to stay readable. */
const FIXED = {
  dark: { ok: "#9ece6a", warn: "#e0af68", alert: "#f7768e" },
  light: { ok: "#2f7d1f", warn: "#9a5a00", alert: "#c01f3c" },
};

/** Lowest contrast each text colour may have on any panel. */
const MIN = { fg: 7, muted: 5.5, text: 4.5 };

type RGB = [number, number, number];
const BLACK: RGB = [0, 0, 0];
const WHITE: RGB = [255, 255, 255];

function parse(hex: string | undefined): RGB | null {
  const m = hex?.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const toHex = (c: RGB) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
const mix = (a: RGB, b: RGB, t: number): RGB => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t) as RGB;

function luminance([r, g, b]: RGB): number {
  const f = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a: RGB, b: RGB): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

const worst = (c: RGB, grounds: RGB[]) => Math.min(...grounds.map((g) => contrast(c, g)));

/** Nudge `color` toward `toward` until it reads at `min`:1 on every ground. */
function readable(color: RGB, grounds: RGB[], min: number, toward: RGB): RGB {
  for (let t = 0; t < 1; t += 0.05) {
    const c = mix(color, toward, t);
    if (worst(c, grounds) >= min) return c;
  }
  return toward;
}

/** The variables to set for a rice palette, already corrected for contrast. */
export function themeVars(p: Palette): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of ROLES) if (parse(p[r])) out[r] = p[r];

  const bg = parse(p.bg);
  const fg = parse(p.fg);
  if (!bg || !fg) return out;
  const grounds = [bg, parse(p.surface), parse(p.overlay)].filter(Boolean) as RGB[];
  // whichever end of the scale stands out more from this wallpaper's panels
  const far = worst(WHITE, grounds) >= worst(BLACK, grounds) ? WHITE : BLACK;
  const text = readable(fg, grounds, MIN.fg, far);
  out.fg = toHex(text);
  // toward black or white, not toward the text colour, so the hue survives
  const set = (name: string, c: RGB | null, min: number) => c && (out[name] = toHex(readable(c, grounds, min, far)));
  set("muted", parse(p.muted), MIN.muted);
  set("accent", parse(p.accent), MIN.text);
  set("accent2", parse(p.accent2), MIN.text);
  for (const [k, v] of Object.entries(far === BLACK ? FIXED.light : FIXED.dark)) set(k, parse(v), MIN.text);

  const accent = parse(out.accent);
  if (accent) out["on-accent"] = toHex([bg, text, WHITE, BLACK].find((c) => contrast(c, accent) >= MIN.text) ?? BLACK);
  return out;
}

export function applyPalette(p: Palette | null) {
  const root = document.documentElement.style;
  const vars = p ? themeVars(p) : {};
  for (const name of [...ROLES, ...Object.keys(FIXED.dark), "on-accent"]) {
    if (vars[name]) root.setProperty(`--${name}`, vars[name]);
    else root.removeProperty(`--${name}`);
  }
  // native parts (scrollbars, select lists, checkboxes) follow light or dark too
  const bg = parse(vars.bg);
  root.colorScheme = bg && luminance(bg) > 0.18 ? "light" : "dark";
}
