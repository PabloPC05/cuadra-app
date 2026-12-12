// Ticket scanner: reads the VERI*FACTU QR printed on Spanish tickets (the AEAT link with
// NIF, series/number, date and total) and either fills the movement that is being written
// (`mode=fill`) or drops the ticket in the group inbox ("Bandeja de tickets").
//
// The camera UI is conventionally dark, so the overlay uses white text on a scrim; the
// reading panel uses the theme colours. Without a QR, «Sin QR: hacer foto» files a ticket
// with just the photo, to be completed later by hand or by Claude through the MCP.

import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, Banner, Button, Icon, Row, Section, TextField } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { longDate } from '@/lib/dates';
import {
  formatMoney,
  parseVerifactuQr,
  ticketKey,
  type Attachment,
  type Ticket,
  type VerifactuQr,
} from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { useGroup, useStore } from '@/lib/store';
import { emitTicketFill } from '@/lib/ticketScan';
import { MIN_TOUCH, radius, spacing, useTheme } from '@/theme';

const NOT_A_TICKET = 'Este QR no es de un ticket';

/** Route params arrive as a string, or as an array when the URL repeats them. */
function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

/** "Mercadona · 12,40 € · 5 de enero de 2025" for the duplicate messages. */
function describeTicket(ticket: Ticket): string {
  const name = ticket.merchant || ticket.suggestion?.title || 'Ticket';
  const amount = ticket.amount === null ? null : formatMoney(ticket.amount, ticket.currency);
  const date = ticket.date === null ? null : longDate(ticket.date);
  return [name, amount, date].filter((part): part is string => part !== null).join(' · ');
}

export default function TicketScanScreen() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ gid?: string | string[]; mode?: string | string[] }>();
  const gid = first(params.gid);
  const fillMode = first(params.mode) === 'fill';

  const { api } = useStore();
  const groupState = useGroup(gid, { live: false });
  const { group, categories, canEdit, canEditOnline, offline } = groupState;

  const [permission, requestPermission] = useCameraPermissions();
  const [qr, setQr] = useState<VerifactuQr | null>(null);
  const [merchant, setMerchant] = useState('');
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [all, setAll] = useState<Ticket[]>([]);
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const handled = useRef(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const allRef = useRef<Ticket[]>([]);
  allRef.current = all;

  const currency = group?.currency ?? 'EUR';

  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace(gid ? `/g/${gid}` : '/');
  }, [gid]);

  useEffect(() => {
    return () => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
      if (closeTimer.current) clearTimeout(closeTimer.current);
    };
  }, []);

  // The whole inbox (done ones too) once, to warn about a ticket already filed here and to
  // know how this group files its tickets from the same shop.
  const loadAll = useCallback(async () => {
    try {
      setAll(await api.listTickets(gid, 'all'));
    } catch {
      // Offline or the route is not there yet: the scanner still works without warnings.
    }
  }, [api, gid]);

  useEffect(() => {
    if (gid) void loadAll();
  }, [gid, loadAll]);

  /** What the last tickets of this seller in this group became (title and category). */
  function learnedFor(nif: string): { title: string; category: string } | null {
    for (const ticket of allRef.current) {
      if (ticket.qr?.nif !== nif) continue;
      if (ticket.suggestion) return ticket.suggestion;
      if (ticket.merchant) return { title: ticket.merchant, category: '' };
    }
    return null;
  }

  const retryLater = useCallback((message: string, delay = 2800) => {
    setHint(message);
    if (resetTimer.current) clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => {
      setHint(null);
      handled.current = false;
    }, delay);
  }, []);

  const onScanned = useCallback(
    (result: BarcodeScanningResult) => {
      if (handled.current || busy) return;
      const scanned = parseVerifactuQr(result.data ?? '');
      if (!scanned) {
        haptics.error();
        // Keep the guard until the message disappears so we don't buzz on every frame.
        handled.current = true;
        retryLater(NOT_A_TICKET);
        return;
      }
      handled.current = true;
      haptics.success();
      if (fillMode) {
        emitTicketFill({
          amount: scanned.amount,
          currency: 'EUR',
          date: scanned.date,
          merchant: learnedFor(scanned.nif)?.title ?? '',
        });
        close();
        return;
      }
      setMerchant(learnedFor(scanned.nif)?.title ?? '');
      setQr(scanned);
    },
    [busy, close, fillMode, retryLater],
  );

  // The whole inbox may arrive after the first scan: it still names the shop.
  useEffect(() => {
    if (!qr) return;
    setMerchant((current) => (current.trim() === '' ? learnedFor(qr.nif)?.title ?? '' : current));
  }, [qr, all]);

  const scanAgain = useCallback(() => {
    haptics.selection();
    setQr(null);
    setAttachment(null);
    setMerchant('');
    handled.current = false;
  }, []);

  const learned = qr ? learnedFor(qr.nif) : null;
  const categoryLabel = learned?.category
    ? categories.find((category) => category.key === learned.category)?.label ?? ''
    : '';
  const duplicate = qr
    ? all.find((ticket) => ticket.qr && ticketKey({ nif: ticket.qr.nif, numserie: ticket.qr.numserie }) === ticketKey(qr)) ?? null
    : null;

  const showError = useCallback((title: string, error: unknown) => {
    const message = error instanceof ApiError ? error.message : 'Vuelve a intentarlo en un momento.';
    Alert.alert(title, message);
  }, []);

  async function save(destination: 'edit' | 'inbox'): Promise<void> {
    if (!qr || busy) return;
    if (!canEdit) {
      haptics.error();
      Alert.alert('No se puede apuntar el ticket', 'Este enlace es de solo lectura o el grupo está archivado.');
      return;
    }
    if (offline) {
      haptics.error();
      Alert.alert('Sin conexión', 'Necesitas conexión para apuntar el ticket. Lo puedes intentar en un momento.');
      return;
    }
    setBusy(true);
    try {
      const ticket = await groupState.createTicket({
        qrText: qr.url,
        merchant: merchant.trim(),
        ...(attachment ? { attachmentId: attachment.id } : {}),
      });
      haptics.success();
      if (destination === 'edit') {
        router.replace(`/g/${gid}/tx/new?ticket=${ticket.id}`);
        return;
      }
      setSent(true);
      closeTimer.current = setTimeout(close, 1300);
    } catch (error) {
      haptics.error();
      const status = error instanceof ApiError ? error.status : 0;
      if (status === 409) {
        await loadAll();
        setHint(null);
        return;
      }
      showError('No se pudo apuntar el ticket', error);
    } finally {
      setBusy(false);
    }
  }

  async function pickPhoto(): Promise<ImagePicker.ImagePickerAsset | null> {
    if (Platform.OS === 'web') return null;
    const granted = await ImagePicker.requestCameraPermissionsAsync();
    if (!granted.granted) {
      Alert.alert(
        'Permiso de cámara',
        'Cuadra usa la cámara para leer el QR y fotografiar el ticket. Puedes activarla en los ajustes del teléfono.',
        [
          { text: 'Ahora no', style: 'cancel' },
          { text: 'Abrir ajustes', onPress: () => void Linking.openSettings() },
        ],
      );
      return null;
    }
    try {
      const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.7, exif: false });
      if (result.canceled) return null;
      return result.assets[0] ?? null;
    } catch {
      Alert.alert('No se pudo abrir la cámara', 'Inténtalo de nuevo en un momento.');
      return null;
    }
  }

  /** Photo attached to the ticket that is being read (goes with the QR). */
  async function addPhoto(): Promise<void> {
    if (busy) return;
    const asset = await pickPhoto();
    if (!asset) return;
    setBusy(true);
    try {
      setAttachment(await groupState.uploadAttachment(asset.uri, asset.mimeType ?? 'image/jpeg'));
      haptics.success();
    } catch (error) {
      haptics.error();
      showError('No se pudo subir la foto', error);
    } finally {
      setBusy(false);
    }
  }

  /** No QR at all: the photo alone goes to the inbox to be completed later. */
  async function photoOnly(): Promise<void> {
    if (busy) return;
    if (!canEdit) {
      haptics.error();
      Alert.alert('No se puede apuntar el ticket', 'Este enlace es de solo lectura o el grupo está archivado.');
      return;
    }
    if (!canEditOnline) {
      haptics.error();
      Alert.alert('Sin conexión', 'Necesitas conexión para guardar la foto del ticket.');
      return;
    }
    const asset = await pickPhoto();
    if (!asset) return;
    setBusy(true);
    try {
      const uploaded = await groupState.uploadAttachment(asset.uri, asset.mimeType ?? 'image/jpeg');
      await groupState.createTicket({ attachmentId: uploaded.id });
      haptics.success();
      setSent(true);
      closeTimer.current = setTimeout(close, 1300);
    } catch (error) {
      haptics.error();
      showError('No se pudo guardar el ticket', error);
    } finally {
      setBusy(false);
    }
  }

  // ---------------------------------------------------------------------------- render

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

  if (Platform.OS === 'web') {
    return (
      <View style={[styles.screen, { backgroundColor: colors.background }]}>
        <Stack.Screen options={{ headerShown: false }} />
        <View style={[styles.topBarSolid, { paddingTop: insets.top + spacing.sm }]}>
          <AppText variant="headline" accessibilityRole="header">
            Escanear ticket
          </AppText>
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
            La cámara del navegador no sirve para leer el QR de un ticket. Abre Cuadra en el iPhone o en el Android y
            apunta el ticket desde el grupo.
          </AppText>
          <Button title="Cerrar" variant="tinted" onPress={close} />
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
            Cuadra usa la cámara para leer el QR del ticket y, si quieres, para fotografiarlo. Las fotos solo se suben
            al grupo cuando lo pides.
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
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={qr || busy || sent ? undefined : onScanned}
      />

      <View style={[styles.topBar, { paddingTop: insets.top + spacing.sm }]} pointerEvents="box-none">
        <AppText variant="headline" style={styles.whiteText} accessibilityRole="header">
          Escanear ticket
        </AppText>
        <View style={styles.grow} />
        {closeButton}
      </View>

      {qr === null && !sent ? (
        <>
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
              <AppText variant="subheadline" style={[styles.whiteText, styles.center]}>
                Apunta al código QR del ticket
              </AppText>
            )}
            <Button
              title="Sin QR: hacer foto"
              variant="tinted"
              size="medium"
              icon={{ ios: 'camera', android: 'photo_camera' }}
              onPress={() => void photoOnly()}
              loading={busy}
              accessibilityHint="Guarda solo la foto del ticket en la bandeja para apuntarlo luego"
            />
          </View>
        </>
      ) : null}

      {sent ? (
        <View style={styles.sentWrap} pointerEvents="none">
          <View style={[styles.sentCard, { backgroundColor: colors.card }]} accessibilityRole="alert">
            <Icon ios="checkmark.circle.fill" android="check_circle" size={34} color={colors.positive} />
            <AppText variant="headline" align="center">
              En la bandeja
            </AppText>
            <AppText variant="subheadline" color="secondary" align="center">
              Alguien —o Claude, desde el MCP— lo apuntará luego.
            </AppText>
          </View>
        </View>
      ) : null}

      {qr !== null && !sent ? (
        <View style={[styles.panel, { backgroundColor: colors.background, paddingBottom: insets.bottom + spacing.md }]}>
          <View style={[styles.grabber, { backgroundColor: colors.tertiaryLabel }]} />
          <ScrollView
            contentContainerStyle={styles.panelContent}
            showsVerticalScrollIndicator={false}
            accessibilityLabel="Datos leídos del ticket"
          >
            <View style={styles.panelHead}>
              <AppText variant="headline" accessibilityRole="header">
                Ticket leído
              </AppText>
              <View style={styles.grow} />
              <Button title="Escanear otro" variant="plain" size="small" onPress={scanAgain} />
            </View>

            <View
              style={styles.amountWrap}
              accessible
              accessibilityLabel={`Importe ${formatMoney(qr.amount, currency)}, ${longDate(qr.date)}`}
            >
              <AppText variant="largeTitle" tabular>
                {formatMoney(qr.amount, currency)}
              </AppText>
              <AppText color="secondary">{longDate(qr.date)}</AppText>
            </View>

            {duplicate ? (
              <Banner
                tone="warning"
                icon={{ ios: 'exclamationmark.triangle.fill', android: 'warning' }}
                text={`Este ticket ya está apuntado: ${describeTicket(duplicate)}`}
              />
            ) : null}

            <Section header="Comercio" footer={learned ? 'Se reutiliza el nombre del último ticket de este comercio.' : undefined}>
              {learned ? (
                <Row
                  title={categoryLabel === '' ? learned.title : `${learned.title} · ${categoryLabel}`}
                  subtitle="Ya lo apuntaste así en este grupo"
                  leading={<Icon ios="storefront" android="storefront" size={20} color={colors.tint} />}
                  accessibilityLabel={`Comercio, ${learned.title}${categoryLabel === '' ? '' : `, ${categoryLabel}`}`}
                />
              ) : (
                <View style={styles.fieldRow}>
                  <TextField
                    label="Comercio"
                    value={merchant}
                    onChangeText={setMerchant}
                    placeholder="Mercadona, Bar Pepe…"
                    maxLength={80}
                    returnKeyType="done"
                    accessibilityLabel="Comercio"
                    accessibilityHint="El nombre de la tienda o del bar"
                  />
                </View>
              )}
            </Section>

            <Section header="Del QR">
              <Row title="NIF" value={qr.nif} />
              <Row title="Número" value={qr.numserie} />
              {qr.test ? <Row title="Entorno de pruebas de Hacienda" /> : null}
            </Section>

            <Section header="Foto (opcional)" footer={offline ? 'Necesitas conexión para subir la foto.' : undefined}>
              {attachment ? (
                <Row
                  title="Quitar la foto"
                  leading={<Image source={{ uri: groupState.attachmentUrl(attachment.id) }} style={styles.thumb} contentFit="cover" />}
                  destructive
                  disabled={busy}
                  onPress={() => {
                    haptics.selection();
                    setAttachment(null);
                  }}
                  accessibilityLabel="Quitar la foto del ticket"
                />
              ) : (
                <Row
                  title="Añadir foto"
                  leading={<Icon ios="camera" android="photo_camera" size={20} color={colors.tint} />}
                  action
                  disabled={busy || offline}
                  onPress={() => void addPhoto()}
                  accessibilityLabel="Añadir foto"
                  accessibilityHint="Haz una foto del ticket para adjuntarla"
                />
              )}
            </Section>

            <View style={styles.actions}>
              <Button
                title="Apuntar ahora"
                icon={{ ios: 'arrow.right.circle', android: 'arrow_circle_right' }}
                onPress={() => void save('edit')}
                loading={busy}
                disabled={!!duplicate}
                accessibilityHint="Crea el ticket y abre el movimiento para decir quién pagó y para quién"
              />
              <Button
                title="Dejar en la bandeja"
                variant="tinted"
                icon={{ ios: 'tray.and.arrow.down', android: 'move_to_inbox' }}
                onPress={() => void save('inbox')}
                disabled={busy || !!duplicate}
                accessibilityHint="Guarda el ticket para apuntarlo más tarde o desde Claude"
              />
            </View>
          </ScrollView>
        </View>
      ) : null}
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
  centered: { flex: 1, justifyContent: 'center', gap: spacing.md, paddingHorizontal: spacing.xl, paddingBottom: spacing.xxl },
  panel: {
    marginTop: 'auto',
    borderTopLeftRadius: radius.lg + 4,
    borderTopRightRadius: radius.lg + 4,
    maxHeight: '88%',
    paddingTop: spacing.sm,
  },
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: 3, marginBottom: spacing.sm },
  panelContent: { paddingBottom: spacing.md, gap: spacing.sm },
  panelHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
  },
  amountWrap: { paddingHorizontal: spacing.lg, gap: spacing.xs },
  fieldRow: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  thumb: { width: 34, height: 34, borderRadius: radius.sm, backgroundColor: '#00000014' },
  actions: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  sentWrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  sentCard: {
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.xl,
    borderRadius: radius.lg,
    maxWidth: 320,
  },
});
