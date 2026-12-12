// Read state of the assistant chat ("Asistente"): the last time this device opened the
// conversation of a group, so the group screen can show a dot when Claude answered and
// nobody has looked yet. Kept apart from the store: losing it only costs one extra dot.

import AsyncStorage from '@react-native-async-storage/async-storage';

const keyFor = (gid: string) => `cuadra:chatSeen:${gid}`;

export async function loadChatSeen(gid: string): Promise<string | null> {
  try {
    const raw = await AsyncStorage.getItem(keyFor(gid));
    return raw !== null && raw !== '' ? raw : null;
  } catch {
    return null;
  }
}

export async function saveChatSeen(gid: string, at: string): Promise<void> {
  try {
    await AsyncStorage.setItem(keyFor(gid), at);
  } catch {
    // Best effort: the dot may stay for one refresh.
  }
}
