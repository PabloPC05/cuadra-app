// Where the Cuadra server lives.
// Order: value saved in the app settings > EXPO_PUBLIC_API_URL > (web) same origin >
// (development) the computer running Metro on port 8787 > http://localhost:8787.

import Constants from 'expo-constants';
import { Platform } from 'react-native';

export const API_PORT = 8787;

export function defaultServerUrl(): string {
  const fromEnv = process.env.EXPO_PUBLIC_API_URL;
  if (fromEnv) return stripSlash(fromEnv);
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location) {
    const { protocol, hostname, port } = window.location;
    // Served by the Cuadra server itself: same origin. Expo dev server (8081): API on 8787.
    if (port === '8081' || port === '19006') return `${protocol}//${hostname}:${API_PORT}`;
    return window.location.origin;
  }
  const hostUri = Constants.expoConfig?.hostUri; // e.g. "192.168.1.20:8081" in development
  if (hostUri) {
    const host = hostUri.split(':')[0];
    if (host) return `http://${host}:${API_PORT}`;
  }
  return `http://localhost:${API_PORT}`;
}

export function stripSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/** Deep link that opens the group directly in the installed app. */
export function appLink(groupId: string): string {
  return `cuadra://g/${groupId}`;
}

/**
 * Link to share a group. Cuadra is mobile-only, so this is the app deep link; the
 * server URL is accepted for call-site compatibility but not used.
 */
export function shareLink(_serverUrl: string, groupId: string): string {
  return appLink(groupId);
}

/** Text for the share sheet: app link plus the code to paste in «Unirme a un grupo». */
export function shareMessage(groupName: string, groupId: string): string {
  return [
    `Únete a «${groupName}» en Cuadra para repartir los gastos:`,
    appLink(groupId),
    '',
    `Si el enlace no se abre, en Cuadra toca «Unirme con un enlace» y pega este código: ${groupId}`,
  ].join('\n');
}

/**
 * Extract a group id from whatever the user pasted: an app link ("cuadra://g/<id>"),
 * a whole share message, or the bare code. Returns null if nothing usable.
 */
export function parseGroupLink(input: string): string | null {
  const text = input.trim();
  const match = /(?:#\/g\/|\/g\/|^g\/)([A-Za-z0-9_-]{8,64})/.exec(text);
  if (match) return match[1];
  if (/^[A-Za-z0-9_-]{8,64}$/.test(text)) return text;
  // A pasted share message: take the code after "código:".
  const code = /código:\s*([A-Za-z0-9_-]{8,64})/i.exec(text);
  return code ? code[1] : null;
}
