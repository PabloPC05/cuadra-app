// Push notifications with expo-notifications. The preference is persisted and starts off:
// permission is only asked when the user turns notifications on (the settings screen
// explains why first). Turning them on gets the Expo push token, registers it in every group
// I belong to (POST /devices with my memberId) and keeps it registered when I change member
// or join a new group; turning them off (or forgetting a group) unregisters the device.
// Tapping a notification opens its group, also when it launched the app.

import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { Platform } from 'react-native';

import type { Api } from './api';
import type { RegisterDeviceBody } from './domain';
import * as storage from './storage';

/** Android notification channel used for everything. */
export const ANDROID_CHANNEL = 'default';

/** Why notifications could not be turned on when there is no EAS project / device. */
export const EAS_REASON = 'Las notificaciones necesitan una compilación de la app con EAS';
export const WEB_REASON = 'Las notificaciones solo funcionan en la app de iPhone y Android';
export const PERMISSION_REASON =
  'No has dado permiso para las notificaciones. Actívalas en los ajustes del teléfono.';
export const NETWORK_REASON =
  'No se pudieron activar las notificaciones. Comprueba tu conexión e inténtalo de nuevo.';

/** Delay before opening a group from a cold start, so the navigator is mounted. */
const COLD_START_DELAY_MS = 600;

export interface NotificationsController {
  /** Current preference (persisted). */
  enabled(): boolean;
  /** Turns notifications on/off; on = request permission + register all groups. Returns the final state. */
  setEnabled(on: boolean): Promise<boolean>;
  /** Register this device in one group (after create/join/setMe). No-op when disabled. */
  registerGroup(gid: string): Promise<void>;
  /** Register this device in every group (again) after `me` changed. No-op when disabled. */
  registerAll(): Promise<void>;
  unregisterGroup(gid: string): Promise<void>;
  subscribe(listener: () => void): () => void;
  /** Why turning notifications on failed (Spanish, for the UI); null when enabled. */
  reason(): string | null;
  /** Installs the foreground handler and the tap listeners. Idempotent. */
  start(): void;
}

export interface NotificationsDeps {
  getApi: () => Api;
  getGroupIds: () => string[];
  getMe: () => Record<string, string>;
}

/** EAS project id (needed by the Expo push service), or null when the app has none yet. */
function projectIdOf(): string | null {
  const fromExtra: unknown = Constants.expoConfig?.extra?.eas?.projectId;
  if (typeof fromExtra === 'string' && fromExtra.trim() !== '') return fromExtra.trim();
  const fromConfig: unknown = (Constants.easConfig as { projectId?: unknown } | null)?.projectId;
  if (typeof fromConfig === 'string' && fromConfig.trim() !== '') return fromConfig.trim();
  return null;
}

function devicePlatform(): RegisterDeviceBody['platform'] {
  if (Platform.OS === 'android') return 'android';
  if (Platform.OS === 'ios') return 'ios';
  return 'web';
}

/** `data.groupId` of a notification response, if present. */
function groupIdOf(response: Notifications.NotificationResponse | null): string | null {
  const data = response?.notification?.request?.content?.data;
  const gid = data ? data.groupId : null;
  return typeof gid === 'string' && gid !== '' ? gid : null;
}

export function createNotifications(deps: NotificationsDeps): NotificationsController {
  let enabledFlag = false;
  let reasonMessage: string | null = null;
  let token: string | null = null;
  let bootPromise: Promise<void> | null = null;
  let tokenPromise: Promise<string | null> | null = null;
  let started = false;
  /** gid -> "token|memberId" of the last successful registration. */
  const registered = new Map<string, string>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // ignore
      }
    }
  };

  const boot = (): Promise<void> => {
    if (bootPromise) return bootPromise;
    bootPromise = (async () => {
      const [savedEnabled, savedToken] = await Promise.all([
        storage.loadNotificationsEnabled(),
        storage.loadPushToken(),
      ]);
      enabledFlag = savedEnabled;
      token = savedToken;
      notify();
      if (enabledFlag) void registerAll();
    })();
    return bootPromise;
  };

  const installHandler = () => {
    try {
      Notifications.setNotificationHandler({
        // Foreground: show the banner and the list entry, like a real push.
        handleNotification: async () => ({
          shouldShowBanner: true,
          shouldShowList: true,
          shouldPlaySound: true,
          shouldSetBadge: false,
        }),
      });
    } catch {
      // Not available (web / Expo Go).
    }
  };

  const ensureChannel = async () => {
    if (Platform.OS !== 'android') return;
    try {
      await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL, {
        name: 'Cuadra',
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#0F9D8A',
        sound: 'default',
      });
    } catch {
      // ignore
    }
  };

  const ensurePermission = async (request: boolean): Promise<boolean> => {
    const current = await Notifications.getPermissionsAsync();
    if (current.granted || current.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL) {
      return true;
    }
    if (!request) return false;
    const asked = await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowBadge: true, allowSound: true },
    });
    return asked.granted || asked.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
  };

  /** Expo push token of this device, or null (with `reasonMessage` set). */
  const fetchToken = (request: boolean): Promise<string | null> => {
    if (token) return Promise.resolve(token);
    if (tokenPromise) return tokenPromise;
    tokenPromise = (async () => {
      try {
        if (Platform.OS === 'web') {
          reasonMessage = WEB_REASON;
          return null;
        }
        if (!Device.isDevice) {
          // Simulator / emulator: push tokens only exist on real hardware.
          reasonMessage = EAS_REASON;
          return null;
        }
        const projectId = projectIdOf();
        if (projectId === null) {
          reasonMessage = EAS_REASON;
          return null;
        }
        if (!(await ensurePermission(request))) {
          reasonMessage = PERMISSION_REASON;
          return null;
        }
        await ensureChannel();
        const result = await Notifications.getExpoPushTokenAsync({ projectId });
        token = result.data;
        await storage.savePushToken(result.data);
        return result.data;
      } catch {
        // The push service could not be reached (offline) or the app has no push credentials.
        reasonMessage = NETWORK_REASON;
        return null;
      }
    })().then(
      (value) => {
        tokenPromise = null;
        return value;
      },
      () => {
        tokenPromise = null;
        return null;
      },
    );
    return tokenPromise;
  };

  const registerGroup = async (gid: string): Promise<void> => {
    if (!enabledFlag || !gid) return;
    const pushToken = token ?? (await fetchToken(false));
    if (!pushToken) return;
    const memberId = deps.getMe()[gid] ?? '';
    const key = `${pushToken}|${memberId}`;
    if (registered.get(gid) === key) return;
    try {
      await deps.getApi().registerDevice(gid, {
        token: pushToken,
        memberId: memberId === '' ? null : memberId,
        platform: devicePlatform(),
      });
      registered.set(gid, key);
    } catch {
      // Offline or the server is down: retried on the next refresh, me change or start.
    }
  };

  const registerAll = async (): Promise<void> => {
    if (!enabledFlag) return;
    await Promise.all(deps.getGroupIds().map((gid) => registerGroup(gid)));
  };

  const unregisterGroup = async (gid: string): Promise<void> => {
    registered.delete(gid);
    if (!token) return;
    try {
      await deps.getApi().unregisterDevice(gid, token);
    } catch {
      // Best effort: the server drops tokens the push service reports as invalid.
    }
  };

  const setEnabled = async (on: boolean): Promise<boolean> => {
    await boot();
    if (!on) {
      enabledFlag = false;
      reasonMessage = null;
      await storage.saveNotificationsEnabled(false);
      notify();
      const gids = deps.getGroupIds();
      await Promise.all(gids.map((gid) => unregisterGroup(gid)));
      registered.clear();
      return false;
    }
    reasonMessage = null;
    const pushToken = await fetchToken(true);
    if (!pushToken) {
      enabledFlag = false;
      await storage.saveNotificationsEnabled(false);
      notify();
      return false;
    }
    enabledFlag = true;
    await storage.saveNotificationsEnabled(true);
    notify();
    await registerAll();
    return true;
  };

  const openGroup = (gid: string) => {
    try {
      router.push(`/g/${gid}`);
    } catch {
      // Navigator not ready yet.
    }
  };

  const start = () => {
    if (started) return;
    started = true;
    installHandler();
    void boot();
    try {
      Notifications.addNotificationResponseReceivedListener((response) => {
        const gid = groupIdOf(response);
        if (gid !== null) openGroup(gid);
      });
    } catch {
      // ignore
    }
    // Cold start: the app was launched by tapping a notification.
    setTimeout(() => {
      void Notifications.getLastNotificationResponseAsync()
        .then((response) => {
          const gid = groupIdOf(response);
          if (gid !== null) openGroup(gid);
          // One navigation per tap: forget the response once it has been handled.
          if (response) Notifications.clearLastNotificationResponse();
        })
        .catch(() => undefined);
    }, COLD_START_DELAY_MS);
  };

  void boot();

  return {
    enabled: () => enabledFlag,
    setEnabled,
    registerGroup,
    registerAll,
    unregisterGroup,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reason: () => reasonMessage,
    start,
  };
}
