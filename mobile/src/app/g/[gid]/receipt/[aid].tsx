// Full-screen ticket viewer (a fullScreenModal without navigation bar, declared in the
// root layout): black background, the photo fitted, pinch-to-zoom on iOS and a double tap
// on Android, plus a share button that saves a cache copy and opens the share sheet.

import { Image } from 'expo-image';
import { File, Paths } from 'expo-file-system';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, Button, Icon } from '@/components/ui';
import { useStore } from '@/lib/store';
import { MIN_TOUCH, spacing } from '@/theme';

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

export default function ReceiptScreen() {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const params = useLocalSearchParams<{ gid: string | string[]; aid: string | string[] }>();
  const gid = first(params.gid);
  const aid = first(params.aid);
  const { api } = useStore();

  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const lastTap = useRef(0);

  const url = gid && aid ? api.attachmentUrl(gid, aid) : '';

  function close(): void {
    if (router.canGoBack()) router.back();
    else router.replace(`/g/${gid}`);
  }

  /** Android/web: a double tap toggles a 2x zoom (iOS pinches inside the ScrollView). */
  function handleDoubleTap(): void {
    if (Platform.OS === 'ios' || !url) return;
    const now = Date.now();
    if (now - lastTap.current < 300) {
      setZoomed((value) => !value);
      lastTap.current = 0;
      return;
    }
    lastTap.current = now;
  }

  async function share(): Promise<void> {
    if (!url || sharing) return;
    setSharing(true);
    try {
      // Download the bytes and keep them in the cache, then hand the file to the share sheet.
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const contentType = response.headers.get('content-type') ?? 'image/jpeg';
      const extension = contentType.includes('pdf')
        ? 'pdf'
        : contentType.includes('png')
          ? 'png'
          : contentType.includes('webp')
            ? 'webp'
            : contentType.includes('heic')
              ? 'heic'
              : 'jpg';
      const file = new File(Paths.cache, `ticket-${aid}.${extension}`);
      file.create({ overwrite: true });
      await file.write(bytes);
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(file.uri, { mimeType: contentType, dialogTitle: 'Compartir el ticket' });
      } else {
        Alert.alert('No se puede compartir', 'Este teléfono no tiene ninguna app para compartir archivos.');
      }
    } catch {
      Alert.alert('No se pudo compartir el ticket', 'Comprueba tu conexión e inténtalo de nuevo.');
    } finally {
      setSharing(false);
    }
  }

  const photo = url ? (
    <Image
      key={attempt}
      source={{ uri: url }}
      style={{ width, height }}
      contentFit="contain"
      cachePolicy={attempt === 0 ? 'memory-disk' : 'none'}
      onLoadStart={() => {
        setLoading(true);
        setFailed(false);
      }}
      onLoad={() => setLoading(false)}
      onError={() => {
        setLoading(false);
        setFailed(true);
      }}
      accessibilityLabel="Ticket"
      accessibilityHint={Platform.OS === 'ios' ? 'Pellizca para ampliar' : 'Toca dos veces para ampliar'}
    />
  ) : null;

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ headerShown: false, title: 'Ticket' }} />

      {Platform.OS === 'ios' ? (
        <ScrollView
          style={styles.flex}
          contentContainerStyle={[styles.center, { width, height }]}
          maximumZoomScale={4}
          minimumZoomScale={1}
          bouncesZoom
          centerContent
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          contentInsetAdjustmentBehavior="never"
        >
          {photo}
        </ScrollView>
      ) : (
        <Pressable
          onPress={handleDoubleTap}
          style={styles.flex}
          accessibilityRole="imagebutton"
          accessibilityLabel={zoomed ? 'Ticket ampliado' : 'Ticket'}
          accessibilityHint="Toca dos veces para ampliar o reducir"
        >
          <View style={[styles.center, styles.flex, zoomed ? styles.zoomed : null]}>{photo}</View>
        </Pressable>
      )}

      {loading && !failed && url ? (
        <View style={styles.loading} pointerEvents="none">
          <ActivityIndicator color="#FFFFFF" />
        </View>
      ) : null}

      {!url || failed ? (
        <View style={styles.errorWrap} pointerEvents="box-none">
          <AppText color="onTint" align="center" style={styles.errorText}>
            {!url ? 'No se encontró el ticket.' : 'No se pudo cargar el ticket.'}
          </AppText>
          {url ? (
            <Button
              title="Reintentar"
              variant="tinted"
              onPress={() => {
                setFailed(false);
                setLoading(true);
                setAttempt((value) => value + 1);
              }}
            />
          ) : null}
        </View>
      ) : null}

      <View style={[styles.topBar, { paddingTop: insets.top + spacing.sm }]} pointerEvents="box-none">
        <Pressable
          onPress={close}
          accessibilityRole="button"
          accessibilityLabel="Cerrar"
          hitSlop={8}
          style={({ pressed }) => [styles.circle, pressed ? { opacity: 0.6 } : null]}
        >
          <Icon ios="xmark" android="close" size={18} color="#FFFFFF" />
        </Pressable>
        <View style={styles.flex} />
        <Pressable
          onPress={() => void share()}
          disabled={sharing || !url}
          accessibilityRole="button"
          accessibilityLabel="Compartir ticket"
          accessibilityState={{ disabled: sharing || !url, busy: sharing }}
          hitSlop={8}
          style={({ pressed }) => [styles.circle, pressed ? { opacity: 0.6 } : null]}
        >
          {sharing ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Icon ios="square.and.arrow.up" android="share" size={18} color="#FFFFFF" />
          )}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // A photo viewer stays black in both light and dark mode, like the Photos app.
  screen: { flex: 1, backgroundColor: '#000000' },
  flex: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  zoomed: { transform: [{ scale: 2 }] },
  loading: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  errorWrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xxl,
  },
  errorText: { opacity: 0.85 },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
  },
  circle: {
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    borderRadius: MIN_TOUCH / 2,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
