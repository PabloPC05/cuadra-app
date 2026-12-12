// Design tokens following Apple's Human Interface Guidelines (system colors, Dynamic
// Type text styles, 44 pt touch targets, inset grouped lists). The same tokens are used
// on Android, where they read as a clean Material-compatible light/dark theme.

import { Platform, useColorScheme } from 'react-native';

export interface Palette {
  /** Screen background (iOS systemGroupedBackground). */
  background: string;
  /** Cards / list rows (iOS secondarySystemGroupedBackground). */
  card: string;
  /** Nested surfaces inside cards (iOS tertiarySystemGroupedBackground). */
  cardElevated: string;
  label: string;
  secondaryLabel: string;
  tertiaryLabel: string;
  separator: string;
  /** Thin fills for inputs, chips, segmented backgrounds (iOS tertiarySystemFill). */
  fill: string;
  /** Brand accent (buttons, links, selected states). Meets 4.5:1 on card. */
  tint: string;
  /** Text/icon color on top of `tint`. */
  onTint: string;
  /** Translucent tint for "tinted" buttons and selected chips. */
  tintSoft: string;
  /** Money you are owed / positive balance. */
  positive: string;
  /** Money you owe / negative balance / destructive actions. */
  negative: string;
  warning: string;
}

const light: Palette = {
  background: '#F2F2F7',
  card: '#FFFFFF',
  cardElevated: '#F2F2F7',
  label: '#000000',
  secondaryLabel: 'rgba(60,60,67,0.6)',
  tertiaryLabel: 'rgba(60,60,67,0.3)',
  separator: 'rgba(60,60,67,0.29)',
  fill: 'rgba(118,118,128,0.12)',
  tint: '#0B7F70',
  onTint: '#FFFFFF',
  tintSoft: 'rgba(15,157,138,0.14)',
  positive: '#248A3D',
  negative: '#D70015',
  warning: '#C93400',
};

const dark: Palette = {
  background: '#000000',
  card: '#1C1C1E',
  cardElevated: '#2C2C2E',
  label: '#FFFFFF',
  secondaryLabel: 'rgba(235,235,245,0.6)',
  tertiaryLabel: 'rgba(235,235,245,0.3)',
  separator: 'rgba(84,84,88,0.65)',
  fill: 'rgba(118,118,128,0.24)',
  tint: '#2BD4BD',
  onTint: '#00201C',
  tintSoft: 'rgba(43,212,189,0.18)',
  positive: '#30D158',
  negative: '#FF453A',
  warning: '#FF9F0A',
};

/**
 * iOS Dynamic Type text styles at the default "Large" size (pt). React Native scales them
 * with the user's text size setting automatically (allowFontScaling defaults to true).
 */
export const typography = {
  largeTitle: { fontSize: 34, lineHeight: 41, fontWeight: '700' },
  title1: { fontSize: 28, lineHeight: 34, fontWeight: '700' },
  title2: { fontSize: 22, lineHeight: 28, fontWeight: '700' },
  title3: { fontSize: 20, lineHeight: 25, fontWeight: '600' },
  headline: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  body: { fontSize: 17, lineHeight: 22, fontWeight: '400' },
  callout: { fontSize: 16, lineHeight: 21, fontWeight: '400' },
  subheadline: { fontSize: 15, lineHeight: 20, fontWeight: '400' },
  footnote: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  caption1: { fontSize: 12, lineHeight: 16, fontWeight: '400' },
  caption2: { fontSize: 11, lineHeight: 13, fontWeight: '400' },
} as const;

export type TextVariant = keyof typeof typography;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 32,
} as const;

/** Corner radii: inset grouped cards on iOS use ~10-12 pt, buttons 12, sheets are native. */
export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  pill: 999,
} as const;

/** Minimum hit target (HIG: 44x44 pt; Material: 48dp, we use 44 + hitSlop). */
export const MIN_TOUCH = 44;

/** Horizontal margin of inset grouped content (HIG standard layout margin). */
export const SCREEN_MARGIN = 16;

/** Monospaced digits so amounts line up in lists. */
export const tabularNums = { fontVariant: ['tabular-nums'] as ('tabular-nums')[] };

export const fontFamily = Platform.select({
  ios: undefined, // San Francisco (system default)
  android: undefined, // Roboto (system default)
  default: undefined,
});

export interface Theme {
  dark: boolean;
  colors: Palette;
}

export function useTheme(): Theme {
  const scheme = useColorScheme();
  const isDark = scheme === 'dark';
  return { dark: isDark, colors: isDark ? dark : light };
}

export const palettes = { light, dark };
