import { describe, it, expect } from "vitest";

// Test subpath imports directly
import {
  LAYOUTS,
  PALETTES,
  DEVICES,
  themeNames,
  computeThemeTokens,
  ensureMinContrast,
  contrastRatio,
  meetsAA,
  inkOn
} from "../tokens/index.js";

import {
  generateCssVariables,
  themeToCssString,
  applyCssVariables
} from "../css/index.js";

import {
  LayoutProvider,
  useThemeTokens,
  useLayoutMode,
  Card,
  ConsoleFrame,
  RailNav,
  TileNav,
  BottomTabs,
  DeviceFrame,
  BrandedLoader,
  AccessibleButton,
  AccessibleInput,
  AccessibleSelect,
  CrystalMark,
  CrystalProgressBar,
  FocusRing,
  useFocusRing
} from "../react/index.js";

import {
  LayoutProvider as LayoutProviderLayout,
  ConsoleFrame as ConsoleFrameLayout
} from "../layout/index.js";

import { loadTheme, FocusRing as RootFocusRing, useFocusRing as rootUseFocusRing } from "../index.js";

describe("@linkpoint/design-system subpath exports & functional requirements", () => {
  it("Requirement 1: package exports tokens, css, layout, react, and root", () => {
    expect(LAYOUTS).toBeDefined();
    expect(generateCssVariables).toBeDefined();
    expect(LayoutProvider).toBeDefined();
    expect(LayoutProviderLayout).toBe(LayoutProvider);
    expect(ConsoleFrameLayout).toBe(ConsoleFrame);
  });

  it("Requirement 2: ./tokens exports typed registries and embedded WCAG contrast logic", () => {
    expect(LAYOUTS.terminal).toBeDefined();
    expect(PALETTES.ink).toBeDefined();
    expect(DEVICES.ios).toBeDefined();
    expect(themeNames.length).toBeGreaterThan(0);

    // WCAG contrast enforcement check
    const bg = "#0A1112";
    const fg = "#6CFF9A";
    const ratio = contrastRatio(fg, bg);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    expect(meetsAA(fg, bg)).toBe(true);

    const ink = inkOn(bg, ["#6CFF9A"]);
    expect(ink).toBeDefined();

    const lowContrastFg = "#112222";
    const adjusted = ensureMinContrast(lowContrastFg, bg, 4.5);
    expect(contrastRatio(adjusted, bg)).toBeGreaterThanOrEqual(4.5);

    const tokens = computeThemeTokens("terminal", "ink");
    expect(tokens.bg).toBe("#0A1112");
    expect(tokens.pri).toBe("#6CFF9A");
  });

  it("Requirement 3: ./css supplies generateCssVariables and themeToCssString mapping theme tokens", () => {
    const tokens = computeThemeTokens("terminal", "ink");
    const vars = generateCssVariables(tokens);

    expect(vars["--color-pri"]).toBe("#6CFF9A");
    expect(vars["--radius-rs"]).toBe("4px");
    expect(vars["--spacing-pad"]).toBe("12px");
    expect(vars["--font-body"]).toBeDefined();

    const cssString = themeToCssString(tokens, ":root");
    expect(cssString).toContain(":root {");
    expect(cssString).toContain("--color-pri: #6CFF9A;");
    expect(cssString).toContain("--radius-rs: 4px;");
    expect(cssString).toContain("--spacing-pad: 12px;");

    // applyCssVariables should safely handle non-DOM environment without throwing
    expect(() => applyCssVariables(tokens)).not.toThrow();
  });

  it("Requirement 4: ./layout and ./react export UI primitives and hooks", () => {
    expect(Card).toBeDefined();
    expect(ConsoleFrame).toBeDefined();
    expect(RailNav).toBeDefined();
    expect(TileNav).toBeDefined();
    expect(BottomTabs).toBeDefined();
    expect(DeviceFrame).toBeDefined();
    expect(BrandedLoader).toBeDefined();
    expect(AccessibleButton).toBeDefined();
    expect(AccessibleInput).toBeDefined();
    expect(AccessibleSelect).toBeDefined();
    expect(CrystalMark).toBeDefined();
    expect(CrystalProgressBar).toBeDefined();
    expect(useThemeTokens).toBeDefined();
    expect(useLayoutMode).toBeDefined();
    expect(FocusRing).toBeDefined();
    expect(useFocusRing).toBeDefined();
    expect(RootFocusRing).toBe(FocusRing);
    expect(rootUseFocusRing).toBe(useFocusRing);
  });

  it("Constraint: theme loader compatibility", async () => {
    const artDecoTheme = await loadTheme("art-deco");
    expect(artDecoTheme).toBeDefined();
  });

  it("Semantic contrast tokens: enforces WCAG 2.2 AA contrast invariants across all 24 palettes", () => {
    const paletteKeys = Object.keys(PALETTES);
    expect(paletteKeys.length).toBe(24);

    for (const key of paletteKeys) {
      const V = computeThemeTokens("terminal", key);
      const vars = generateCssVariables(V);

      // Required semantic tokens exist and map to CSS custom properties
      for (const tok of [
        "focusRing",
        "onerr",
        "onok",
        "onwarn",
        "scrimBg",
        "scrimInk",
        "scrimInk2",
        "scrimPri",
        "scrimInfo",
      ] as const) {
        expect(V[tok], `[${key}] missing token ${tok}`).toBeTruthy();
        expect(vars[`--${tok}`], `[${key}] missing CSS var --${tok}`).toBe(V[tok]);
        expect(vars[`--color-${tok}`], `[${key}] missing CSS var --color-${tok}`).toBe(V[tok]);
      }

      // WCAG 2.2 SC 1.4.11: focusRing >= 3:1 against bg, surf, surf2
      for (const surface of [V.bg, V.surf, V.surf2]) {
        expect(
          contrastRatio(V.focusRing, surface),
          `[${key}] focusRing (${V.focusRing}) vs surface (${surface})`
        ).toBeGreaterThanOrEqual(3.0);
      }

      // WCAG 2.2 SC 1.4.11: Toggle active knob onpriC >= 3:1 against priC track
      expect(
        contrastRatio(V.onpriC, V.priC),
        `[${key}] onpriC (${V.onpriC}) vs priC (${V.priC})`
      ).toBeGreaterThanOrEqual(3.0);

      // WCAG 2.2 SC 1.4.3: paired status inks >= 4.5:1 against status fills
      expect(
        contrastRatio(V.onerr, V.err),
        `[${key}] onerr (${V.onerr}) vs err (${V.err})`
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(V.onok, V.ok),
        `[${key}] onok (${V.onok}) vs ok (${V.ok})`
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(V.onwarn, V.warn),
        `[${key}] onwarn (${V.onwarn}) vs warn (${V.warn})`
      ).toBeGreaterThanOrEqual(4.5);

      // WCAG 2.2 SC 1.4.3: all scrim foregrounds >= 4.5:1 against scrimBg and fallback #111418
      for (const scrimFg of [V.scrimInk, V.scrimInk2, V.scrimPri, V.scrimInfo]) {
        expect(
          contrastRatio(scrimFg, V.scrimBg),
          `[${key}] scrim fg (${scrimFg}) vs scrimBg (${V.scrimBg})`
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(scrimFg, "#111418"),
          `[${key}] scrim fg (${scrimFg}) vs fallback #111418`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
