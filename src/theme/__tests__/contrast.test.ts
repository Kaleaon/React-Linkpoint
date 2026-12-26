import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { PALETTES } from '../tokens';
import { luminance, contrastRatio, inkOn, ensureMinContrast } from '../contrast';
import { lum, ratio, pickInk } from '../color.js';
import { computeTheme } from '../computeTheme';
import { sanitizeTheme } from '../customTheme.js';
import * as palettesExports from '../palettes';

describe('Theme Token Contrast Engine (WCAG 2.2 SC 1.4.3 & SC 1.4.11)', () => {
  it('ensureMinContrast returns original color when contrast is already >= 4.5', () => {
    const white = '#FFFFFF';
    const darkBg = '#0A1112';
    expect(contrastRatio(white, darkBg)).toBeGreaterThanOrEqual(4.5);
    expect(ensureMinContrast(white, darkBg, 4.5)).toBe(white);
  });

  it('ensureMinContrast adjusts low contrast token on dark background surface', () => {
    const lowContrastToken = '#3E4E5E';
    const darkBg = '#0A1112';
    expect(contrastRatio(lowContrastToken, darkBg)).toBeLessThan(4.5);

    const adjusted = ensureMinContrast(lowContrastToken, darkBg, 4.5);
    expect(contrastRatio(adjusted, darkBg)).toBeGreaterThanOrEqual(4.5);
  });

  it('ensureMinContrast adjusts low contrast token on light background surface', () => {
    const lowContrastToken = '#79D87E';
    const lightBg = '#EAF7FF';
    expect(contrastRatio(lowContrastToken, lightBg)).toBeLessThan(4.5);

    const adjusted = ensureMinContrast(lowContrastToken, lightBg, 4.5);
    expect(contrastRatio(adjusted, lightBg)).toBeGreaterThanOrEqual(4.5);
  });

  it('all 24 palette skins pass 4.5:1 contrast for secondary text, badges, outlines and status tokens after theme resolution', () => {
    const mockState = {
      layout: 'terminal',
      palette: 'ink',
      device: 'ios',
      dense: false,
      screen: 'World',
      cond: 'normal',
    };
    const mockCf = () => ({});

    const targetTokens = [
      'ink2',
      'sec',
      'sec2',
      'bdg',
      'outv',
      'ok',
      'err',
      'warn',
      'info',
    ] as const;

    for (const paletteKey of Object.keys(PALETTES)) {
      const { V } = computeTheme({ ...mockState, palette: paletteKey }, mockCf);

      for (const tokenKey of targetTokens) {
        const tokenValue = V[tokenKey];
        expect(tokenValue).toBeDefined();

        const ratioBg = contrastRatio(tokenValue, V.bg);
        const ratioSurf = contrastRatio(tokenValue, V.surf);

        expect(
          ratioBg,
          `Palette [${paletteKey}] token [${tokenKey}] (${tokenValue}) vs bg (${V.bg}) contrast ratio ${ratioBg.toFixed(2)} must be >= 4.5`,
        ).toBeGreaterThanOrEqual(4.5);

        expect(
          ratioSurf,
          `Palette [${paletteKey}] token [${tokenKey}] (${tokenValue}) vs surf (${V.surf}) contrast ratio ${ratioSurf.toFixed(2)} must be >= 4.5`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('custom theme sanitization and themeFromPalette enforce minimum contrast for low-contrast tokens', () => {
    const lowContrastColors = {
      pri: '#6CFF9A',
      sec: '#3E4E5E',
      sec2: '#3E4E5E',
      bg: '#0A1112',
      surf: '#0A1112',
      surf2: '#182224',
      ink: '#FFFFFF',
      ink2: '#3E4E5E',
      ok: '#1A3D1A',
      warn: '#3D3D1A',
      err: '#3D1A1A',
    };

    const sanitized = sanitizeTheme({
      name: 'Test Low Contrast',
      colors: lowContrastColors,
    });

    expect(sanitized).not.toBeNull();
    if (sanitized) {
      const colors = sanitized.colors as Record<string, string>;
      expect(contrastRatio(colors.ink2, colors.bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.sec2, colors.bg)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('Universal Focus Rings & Outline Suppression Audit', () => {
  it('index.css implements 2px focus-visible outline using --focusRing with interactive roles and inset log/canvas rules', () => {
    const cssPath = path.resolve(__dirname, '../../index.css');
    const cssContent = fs.readFileSync(cssPath, 'utf-8');

    expect(cssContent).toContain(':focus-visible');
    expect(cssContent).toContain("[role='switch']:focus-visible");
    expect(cssContent).toContain("[role='log']:focus-visible");
    expect(cssContent).toContain('canvas[tabindex]:focus-visible');
    expect(cssContent).toContain("[tabindex]:not([tabindex='-1']):focus-visible");
    expect(cssContent).toContain('canvas:focus-visible');
    expect(cssContent).toContain('outline: 2px solid var(--focusRing, var(--priText, #6cff9a))');
    expect(cssContent).toContain('outline-offset: 2px');
    expect(cssContent).toContain('outline-offset: -2px');
  });

  it('index.css implements focus-within styling for container search fields', () => {
    const cssPath = path.resolve(__dirname, '../../index.css');
    const cssContent = fs.readFileSync(cssPath, 'utf-8');

    expect(cssContent).toContain('.filter-field:focus-within');
    expect(cssContent).toContain('.search-container:focus-within');
  });

  it('index.css reduced-motion rules preserve static transforms and disable skeleton animation', () => {
    const cssPath = path.resolve(__dirname, '../../index.css');
    const cssContent = fs.readFileSync(cssPath, 'utf-8');

    expect(cssContent).toContain('animation-duration: 0.01ms !important');
    expect(cssContent).toContain('animation-iteration-count: 1 !important');
    expect(cssContent).toContain('transition-duration: 0.01ms !important');
    expect(cssContent).toContain('scroll-behavior: auto !important');
    expect(cssContent).not.toContain('transform: none !important');
    expect(cssContent).not.toContain('animation: skeletonPulse');
  });

  it('zero inline outline suppression rules remain in Radar.jsx, Search.jsx, WindowLayoutDialog.jsx, OutfitViewer.jsx, and index.css', () => {
    const filesToAudit = [
      path.resolve(__dirname, '../../screens/Radar.jsx'),
      path.resolve(__dirname, '../../screens/Search.jsx'),
      path.resolve(__dirname, '../../components/WindowLayoutDialog.jsx'),
      path.resolve(__dirname, '../../screens/OutfitViewer.jsx'),
      path.resolve(__dirname, '../../index.css'),
    ];

    for (const filePath of filesToAudit) {
      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).not.toMatch(/outline:\s*['"]?(none|0)['"]?/i);
    }
  });
});

describe('Legacy Color Helpers Alias Compatibility', () => {
  it('lum matches luminance for various color inputs', () => {
    const testColors = ['#FFFFFF', '#000000', '#123456', '#abc', 'rgb(255, 0, 0)', 'invalid'];
    for (const color of testColors) {
      expect(lum(color)).toBe(luminance(color));
    }
  });

  it('ratio matches contrastRatio for color pairs', () => {
    const pairs: [string, string][] = [
      ['#FFFFFF', '#000000'],
      ['#123456', '#789abc'],
      ['#000000', '#000000'],
      ['rgb(255, 255, 255)', 'rgb(0, 0, 0)'],
    ];
    for (const [a, b] of pairs) {
      expect(ratio(a, b)).toBe(contrastRatio(a, b));
    }
  });

  it('pickInk matches inkOn for various background and candidate combinations', () => {
    const bg = '#0A1112';
    const candidates = ['#111111', '#EEEEEE', '#FF0000'];
    expect(pickInk(bg, candidates)).toBe(inkOn(bg, candidates));
    expect(pickInk(bg, undefined)).toBe(inkOn(bg, undefined));
    expect(pickInk('#FFFFFF', [])).toBe(inkOn('#FFFFFF', []));
  });

  it('lum, ratio, and pickInk are direct function aliases to luminance, contrastRatio, and inkOn', () => {
    expect(lum).toBe(luminance);
    expect(ratio).toBe(contrastRatio);
    expect(pickInk).toBe(inkOn);
  });
});

describe('Theme Palette Exports', () => {
  it('exports canonical PALETTES and FAMILIES without deprecated LEGACY_PALETTES alias', () => {
    expect(palettesExports.PALETTES).toBeDefined();
    expect(palettesExports.FAMILIES).toBeDefined();
    expect((palettesExports as Record<string, unknown>).LEGACY_PALETTES).toBeUndefined();
  });
});
