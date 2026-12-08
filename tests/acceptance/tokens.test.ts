import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

interface TokenColor {
  $value: string;
  $type: string;
}

interface ThemeDef {
  label: string;
  mode: 'light' | 'dark';
  color: Record<string, TokenColor>;
}

interface LotusTokensDoc {
  meta: {
    excludedBaselines: string[];
  };
  themes: Record<string, ThemeDef>;
  jobSwatches: Array<{ id: string; label: string; hex: string }>;
}

function srgbChannelToLinear(hexByte: number): number {
  const s = hexByte / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace(/^#/, '');
  expect(clean).toMatch(/^[0-9A-Fa-f]{6}$/);
  const r = srgbChannelToLinear(parseInt(clean.slice(0, 2), 16));
  const g = srgbChannelToLinear(parseInt(clean.slice(2, 4), 16));
  const b = srgbChannelToLinear(parseInt(clean.slice(4, 6), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('LotusPay W3C DTCG Design Tokens, CSS Sync & WCAG 2.2 AA Contrast Gate', () => {
  const raw = readFileSync(resolve(process.cwd(), 'tokens/lotus.tokens.json'), 'utf8');
  const css = readFileSync(resolve(process.cwd(), 'src/styles/lotus.css'), 'utf8');
  const tokens = JSON.parse(raw) as LotusTokensDoc;

  const requiredPairs: Array<[string, string, number]> = [
    ['ink', 'canvas', 4.5],
    ['ink', 'surface', 4.5],
    ['ink', 'surfaceMuted', 4.5],
    ['inkMuted', 'canvas', 4.5],
    ['inkMuted', 'surface', 4.5],
    ['inkMuted', 'surfaceMuted', 4.5],
    ['onPrimary', 'primary', 4.5],
    ['onPrimary', 'primaryHover', 4.5],
    ['onSecondary', 'secondary', 4.5],
    ['primary', 'surface', 4.5],
    ['primary', 'surfaceMuted', 4.5],
    ['primary', 'tabActiveBg', 4.5],
    ['secondary', 'surface', 4.5],
    ['secondary', 'surfaceMuted', 4.5],
    ['gold', 'surface', 4.5],
    ['danger', 'surface', 4.5],
    ['danger', 'surfaceMuted', 4.5],
    ['success', 'surface', 4.5],
    ['warningInk', 'warningBg', 4.5],
  ];

  it('defines all 4 botanical lotus flower themes', () => {
    expect(Object.keys(tokens.themes).sort()).toEqual([
      'jade-pond',
      'lavender-lotus',
      'lotus-dawn',
      'moonlit-lotus',
    ]);
  });

  for (const themeId of ['lotus-dawn', 'lavender-lotus', 'jade-pond', 'moonlit-lotus']) {
    it(`meets WCAG 2.2 AA (>= 4.5:1) on every foreground/background pair + hero CTA in ${themeId}`, () => {
      const theme = tokens.themes[themeId]!;
      for (const [fgKey, bgKey, minRatio] of requiredPairs) {
        const fg = theme.color[fgKey]?.$value;
        const bg = theme.color[bgKey]?.$value;
        expect(fg, `${themeId}.${fgKey}`).toBeDefined();
        expect(bg, `${themeId}.${bgKey}`).toBeDefined();
        const ratio = contrastRatio(fg!, bg!);
        expect(
          ratio,
          `${themeId}: ${fgKey} (${fg}) on ${bgKey} (${bg}) ratio ${ratio.toFixed(2)}:1 < ${minRatio}:1`
        ).toBeGreaterThanOrEqual(minRatio);
      }
      // Hero white button CTA must be >= 7:1 WCAG AAA!
      const ctaInk = theme.color.heroCtaInk!.$value;
      expect(contrastRatio(ctaInk, '#FFFFFF')).toBeGreaterThanOrEqual(7.0);
      // Form control borders must meet WCAG 2.2 SC 1.4.11 Non-Text Contrast (>= 3.0:1 on surface)!
      const controlBorder = theme.color.controlBorder?.$value;
      const surface = theme.color.surface!.$value;
      expect(controlBorder, `${themeId}.controlBorder`).toBeDefined();
      const cbRatio = contrastRatio(controlBorder!, surface);
      expect(
        cbRatio,
        `${themeId}: controlBorder (${controlBorder}) on surface (${surface}) ratio ${cbRatio.toFixed(2)}:1 < 3.0:1`
      ).toBeGreaterThanOrEqual(3.0);
    });
  }

  it('keeps src/styles/lotus.css 100% synchronized with tokens/lotus.tokens.json', () => {
    const cssVarMap: Record<string, string> = {
      canvas: '--lotus-canvas',
      surface: '--lotus-surface',
      surfaceMuted: '--lotus-surface-muted',
      border: '--lotus-border',
      controlBorder: '--lotus-control-border',
      ink: '--lotus-ink',
      inkMuted: '--lotus-ink-muted',
      primary: '--lotus-primary',
      primaryHover: '--lotus-primary-hover',
      onPrimary: '--lotus-on-primary',
      secondary: '--lotus-secondary',
      onSecondary: '--lotus-on-secondary',
      gold: '--lotus-gold',
      warningBg: '--lotus-warning-bg',
      warningInk: '--lotus-warning-ink',
      danger: '--lotus-danger',
      success: '--lotus-success',
      heroCtaInk: '--lotus-hero-cta-ink',
      tabActiveBg: '--lotus-tab-active-bg',
    };

    for (const [themeId, theme] of Object.entries(tokens.themes)) {
      const blockRe = new RegExp(`\\[data-theme="${themeId}"\\]\\s*\\{([\\s\\S]*?)\\}`, 'm');
      const blockMatch = blockRe.exec(css);
      expect(blockMatch, `Missing CSS theme block for ${themeId}`).not.toBeNull();
      const blockBody = blockMatch![1]!;
      for (const [tokKey, cssVar] of Object.entries(cssVarMap)) {
        const expectedHex = theme.color[tokKey]!.$value.toUpperCase();
        const varRe = new RegExp(`${cssVar}:\\s*(#[0-9A-Fa-f]{6})`, 'i');
        const m = varRe.exec(blockBody);
        expect(m, `${themeId} missing ${cssVar}`).not.toBeNull();
        expect(m![1]!.toUpperCase(), `${themeId} ${cssVar} drifted from DTCG token`).toBe(
          expectedHex
        );
      }
    }
  });

  it('documents all 5 excluded visual baselines and uses botanical lotus palette (no terminal black / Lotus Cars red)', () => {
    expect(tokens.meta.excludedBaselines).toEqual([
      'Terminal Dark',
      'Enterprise Dashboard',
      'Clinical Utility',
      'Fitness Tracker',
      'Lotus Cars',
    ]);
    const bannedHexes = new Set(['#000000', '#0A0A0A', '#FF0000', '#CC0000', '#D90429']);
    for (const [id, theme] of Object.entries(tokens.themes)) {
      expect(bannedHexes.has(theme.color.canvas!.$value.toUpperCase()), id).toBe(false);
      expect(bannedHexes.has(theme.color.primary!.$value.toUpperCase()), id).toBe(false);
    }
  });

  it('defines 6 distinct botanical job swatches', () => {
    expect(tokens.jobSwatches).toHaveLength(6);
    const hexes = new Set(tokens.jobSwatches.map((s) => s.hex.toUpperCase()));
    expect(hexes.size).toBe(6);
  });
});
