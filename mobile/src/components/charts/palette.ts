// Colours for the charts. Categories use their own colour when they have one; otherwise
// they take a slot of this palette by their position in the group's category list, so a
// category keeps the same colour when the amounts change. Member colours come from the
// shared contract; the extra hues complete the wheel for long category lists.

import { categoriesFor, categoryInfo, MEMBER_COLORS, type Group } from '@/lib/domain';

/** Fixed chart palette: stable, readable on both the light and the dark background. */
export const CHART_PALETTE: readonly string[] = [
  ...MEMBER_COLORS,
  '#099268', // verde azulado
  '#7048e8', // violeta
  '#f59f00', // ámbar
  '#c2255c', // frambuesa
  '#0b7285', // cian oscuro
  '#5f3dc4', // índigo
];

/** Palette colour for a slot; wraps around when there are more slices than colours. */
export function paletteColor(index: number): string {
  const size = CHART_PALETTE.length;
  const slot = ((Math.round(index) % size) + size) % size;
  return CHART_PALETTE[slot] ?? CHART_PALETTE[0];
}

/** Stable slot for keys that are not in the group's category list (unknown custom keys). */
function hashSlot(key: string): number {
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) | 0;
  return Math.abs(hash);
}

/**
 * Colour of a category key: its own colour (custom categories always have one), else the
 * palette slot matching its position in `categoriesFor(group)`.
 */
/** Hand-picked, well separated colours for the built-in categories. */
const BUILT_IN_COLORS: Readonly<Record<string, string>> = {
  food: '#e8590c',
  groceries: '#2f9e44',
  drinks: '#f59f00',
  transport: '#1c7ed6',
  fuel: '#a61e4d',
  accommodation: '#7048e8',
  tickets: '#e64980',
  shopping: '#0c8599',
  home: '#5c940d',
  utilities: '#3b5bdb',
  health: '#c92a2a',
  gifts: '#be4bdb',
  sport: '#099268',
  other: '#868e96',
  transfer: '#495057',
};

export function categoryColor(group: Pick<Group, 'customCategories'>, key: string): string {
  const info = categoryInfo(group, key);
  if (info.color) return info.color;
  const builtIn = BUILT_IN_COLORS[key];
  if (builtIn) return builtIn;
  const position = categoriesFor(group).findIndex((category) => category.key === key);
  return paletteColor(position >= 0 ? position : hashSlot(key));
}
