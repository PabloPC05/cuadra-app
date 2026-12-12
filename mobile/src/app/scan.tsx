// Full-screen QR scanner: reads the code of a group (the same link that is shared) and
// joins it straight away. Camera UI is conventionally dark, so the overlay uses white text
// on a scrim instead of the theme colours, which would be invisible over the preview.

import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { Stack, router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, Button, Icon } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { parseGroupLink } from '@/lib/config';
import { haptics } from '@/lib/haptics';
import { useStore } from '@/lib/store';
import { MIN_TOUCH, radius, spacing, useTheme } from '@/theme';

const NOT_CUADRA = 'Este código QR no es de Cuadra.';

export default function ScanScreen() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { joinGroup } = useStore();
  const [permission, requestPermission] = useCameraPermissions();
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [torch, setTorch] = useState(false);
  const handled = useRef(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
    };
  }, []);

  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, []);

  /** Shows a message for a moment and lets the camera try again. */
  const retryLater = useCallback((message: string, delay = 2800) => {
    setHint(message);
    if (resetTimer.current) clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => {
      setHint(null);
      handled.current = false;
    }, delay);
  }, []);

  const join = useCallback(
    async (gid: string) => {
      setBusy(true);
      try {
        await joinGroup(gid);
        haptics.success();
        router.replace(`/g/${gid}`);
      } catch (failure) {
        haptics.error();
        setBusy(false);
        const error = failure instanceof ApiError ? failure : new ApiError(String(failure), 0);
        retryLater(error.status === 404 ? 'Ese grupo ya no existe o el enlace ha cambiado.' : error.message);
      }
    },
    [joinGroup, retryLater],
  );

  const onScanned = useCallback(
    (result: BarcodeScanningResult) => {
      if (handled.current || busy) return;
      const gid = parseGroupLink(result.data ?? '');
      if (!gid) {
        haptics.error();
        // Keep the guard until the message disappears so we don't buzz on every frame.
        handled.current = true;
        retryLater(NOT_CUADRA);
        return;
      }
      handled.current = true;
      void join(gid);
    },
    [busy, join, retryLater],
  );

  const closeButton = (
    <Pressable
      onPress={close}
      accessibilityRole="button"
      accessibilityLabel="Cerrar el escáner"
      hitSlop={10}
      style={({ pressed }) => [styles.close, { opacity: pressed ? 0.6 : 1 }]}
    >
      <Icon ios="xmark" android="close" size={20} color="#FFFFFF" />
    </Pressable>
  );

  // The web build has no camera preview worth using: point people at the phone app.
  if (Platform.OS === 'web') {
    return (
      <View style={[styles.screen, { backgroundColor: colors.background }]}>
        <Stack.Screen options={{ headerShown: false }} />
        <View style={[styles.topBarSolid, { paddingTop: insets.top + spacing.sm }]}>
          <View style={styles.grow} />
          <Pressable
            onPress={close}
            accessibilityRole="button"
            accessibilityLabel="Cerrar el escáner"
            hitSlop={10}
            style={({ pressed }) => [styles.close, { backgroundColor: colors.fill, opacity: pressed ? 0.6 : 1 }]}
          >
            <Icon ios="xmark" android="close" size={20} color={colors.label} />
          </Pressable>
        </View>
        <View style={styles.centered}>
          <Icon ios="qrcode.viewfinder" android="qr_code_scanner" size={56} color={colors.secondaryLabel} />
          <AppText variant="title3" align="center">
            Escanea desde el móvil
          </AppText>
          <AppText color="secondary" align="center">
            La cámara del navegador no sirve para esto. Abre Cuadra en el iPhone o en el Android, o pega el enlace
            del grupo en «Unirme con un enlace».
          </AppText>
          <Button
            title="Unirme con un enlace"
            variant="tinted"
            icon={{ ios: 'link', android: 'link' }}
            onPress={() => router.replace('/join')}
          />
        </View>
      </View>
    );
  }

  if (!permission) {
    return (
      <View style={[styles.screen, styles.centeredScreen, { backgroundColor: colors.background }]}>
        <ActivityIndicator color={colors.tint} />
        <AppText color="secondary">Preparando la cámara…</AppText>
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.background }]}>
        <View style={[styles.topBarSolid, { paddingTop: insets.top + spacing.sm }]}>
          <View style={styles.grow} />
          <Pressable
            onPress={close}
            accessibilityRole="button"
            accessibilityLabel="Cerrar el escáner"
            hitSlop={10}
            style={({ pressed }) => [styles.close, { backgroundColor: colors.fill, opacity: pressed ? 0.6 : 1 }]}
          >
            <Icon ios="xmark" android="close" size={20} color={colors.label} />
          </Pressable>
        </View>
        <View style={styles.centered}>
          <Icon ios="camera.fill" android="photo_camera" size={48} color={colors.secondaryLabel} />
          <AppText variant="title3" align="center">
            Necesitamos la cámara
          </AppText>
          <AppText color="secondary" align="center">
            Cuadra usa la cámara solo para leer el código QR de un grupo: no se guarda ninguna foto ni se envía nada.
          </AppText>
          {permission.canAskAgain ? (
            <Button
              title="Permitir cámara"
              icon={{ ios: 'camera.fill', android: 'photo_camera' }}
              onPress={() => void requestPermission()}
            />
          ) : null}
          <Button
            title="Abrir Ajustes"
            variant={permission.canAskAgain ? 'tinted' : 'filled'}
            icon={{ ios: 'gearshape', android: 'settings' }}
            onPress={() => void Linking.openSettings().catch(() => undefined)}
            accessibilityHint="Abre los ajustes del sistema para dar permiso a la cámara"
          />
          <Button title="Unirme con un enlace" variant="tinted" onPress={() => router.replace('/join')} />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        enableTorch={torch}
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={busy ? undefined : onScanned}
      />

      <View style={[styles.topBar, { paddingTop: insets.top + spacing.sm }]} pointerEvents="box-none">
        <AppText variant="headline" style={styles.whiteText} accessibilityRole="header">
          Escanear código
        </AppText>
        <View style={styles.grow} />
        {closeButton}
      </View>

      <View style={styles.middle} pointerEvents="none">
        <View style={[styles.viewfinder, { borderColor: hint ? colors.negative : '#FFFFFF' }]}>
          {busy ? <ActivityIndicator color="#FFFFFF" /> : null}
        </View>
      </View>

      <View style={[styles.bottom, { paddingBottom: Math.max(insets.bottom, spacing.lg) }]}>
        {hint ? (
          <View style={styles.hintPill} accessibilityRole="alert">
            <Icon ios="exclamationmark.triangle.fill" android="error" size={16} color={colors.negative} />
            <AppText variant="subheadline" style={styles.hintText}>
              {hint}
            </AppText>
          </View>
        ) : (
          <AppText variant="subheadline" style={[styles.whiteText, styles.center]} accessibilityRole="text">
            Apunta al código QR del grupo que te han compartido.
          </AppText>
        )}
        <Pressable
          onPress={() => {
            haptics.selection();
            setTorch((on) => !on);
          }}
          accessibilityRole="button"
          accessibilityLabel={torch ? 'Apagar la linterna' : 'Encender la linterna'}
          accessibilityState={{ selected: torch }}
          hitSlop={8}
          style={({ pressed }) => [styles.torch, { opacity: pressed ? 0.6 : 1, backgroundColor: torch ? '#FFFFFF' : 'rgba(255,255,255,0.18)' }]}
        >
          <Icon ios="flashlight.off.fill" android="flashlight_on" size={20} color={torch ? '#000000' : '#FFFFFF'} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000000' },
  centeredScreen: { alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  topBarSolid: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  grow: { flex: 1 },
  close: {
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    borderRadius: MIN_TOUCH / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.18)',
  },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  viewfinder: {
    width: 240,
    height: 240,
    maxWidth: '82%',
    borderRadius: radius.lg + 4,
    borderWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottom: {
    gap: spacing.md,
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  whiteText: { color: '#FFFFFF' },
  center: { textAlign: 'center' },
  hintPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    backgroundColor: 'rgba(0,0,0,0.65)',
  },
  hintText: { flexShrink: 1, color: '#FFFFFF' },
  torch: {
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    borderRadius: MIN_TOUCH / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centered: { flex: 1, justifyContent: 'center', gap: spacing.md, paddingHorizontal: spacing.xl, paddingBottom: spacing.xxl },
});
