// Tickets of a movement: thumbnails of the photos already attached, the ones being
// uploaded (spinner) or retried on failure, and "Añadir ticket", which offers the camera
// or the photo library. The saved ids are the transaction's `receipts`; tapping a
// thumbnail opens the full-screen viewer.

import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Icon, Row, Section } from '@/components/ui';
import { presentActions } from '@/components/ui/ActionSheet';
import type { Attachment } from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { radius, spacing, useTheme } from '@/theme';

/** Most receipts per movement (the server enforces the same limit). */
export const MAX_RECEIPTS = 10;

interface TicketEntry {
  key: string;
  /** Attachment id once the upload finished. */
  attachmentId?: string;
  /** Local URI of the photo while uploading (kept to retry a failed upload). */
  uri?: string;
  mimeType?: string;
  status: 'uploading' | 'saved' | 'error';
}

export interface ReceiptsSectionProps {
  gid: string;
  /** Saved attachment ids, in order. */
  receipts: string[];
  /** useGroup(gid).attachmentUrl */
  attachmentUrl: (attachmentId: string) => string;
  /** useGroup(gid).uploadAttachment */
  upload: (uri: string, contentType: string) => Promise<Attachment>;
  /** Receives the saved ids whenever an upload finishes or a ticket is removed. */
  onChange: (ids: string[]) => void;
  /** Read-only / archived groups: thumbnails only. */
  disabled?: boolean;
  /** No connection: uploading is not possible, the stored ones are still shown. */
  offline?: boolean;
}

export function ReceiptsSection({ gid, receipts, attachmentUrl, upload, onChange, disabled, offline }: ReceiptsSectionProps) {
  const { colors } = useTheme();
  const [entries, setEntries] = useState<TicketEntry[]>(() =>
    receipts.map((id) => ({ key: id, attachmentId: id, status: 'saved' })),
  );
  const lastSent = useRef(receipts.join(','));
  const keySeed = useRef(0);

  // Report the saved ids upwards (never on mount: the form already has them).
  const savedKey = entries
    .filter((entry) => entry.status === 'saved' && entry.attachmentId)
    .map((entry) => entry.attachmentId)
    .join(',');
  useEffect(() => {
    if (savedKey === lastSent.current) return;
    lastSent.current = savedKey;
    onChange(savedKey === '' ? [] : savedKey.split(','));
  }, [savedKey, onChange]);

  function nextKey(): string {
    keySeed.current += 1;
    return `ticket-${keySeed.current}`;
  }

  async function startUpload(entry: TicketEntry): Promise<void> {
    if (!entry.uri) return;
    setEntries((current) => current.map((item) => (item.key === entry.key ? { ...item, status: 'uploading' } : item)));
    try {
      const attachment = await upload(entry.uri, entry.mimeType ?? 'image/jpeg');
      setEntries((current) =>
        current.map((item) =>
          item.key === entry.key ? { ...item, status: 'saved', attachmentId: attachment.id, uri: undefined } : item,
        ),
      );
      haptics.success();
    } catch {
      setEntries((current) => current.map((item) => (item.key === entry.key ? { ...item, status: 'error' } : item)));
      haptics.error();
    }
  }

  function accept(assets: ImagePicker.ImagePickerAsset[], remaining: number): void {
    const created: TicketEntry[] = assets.slice(0, remaining).map((asset) => ({
      key: nextKey(),
      uri: asset.uri,
      mimeType: asset.mimeType,
      status: 'uploading',
    }));
    if (created.length === 0) return;
    haptics.selection();
    setEntries((current) => [...current, ...created]);
    for (const entry of created) void startUpload(entry);
  }

  async function fromCamera(remaining: number): Promise<void> {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      Alert.alert(
        'Permiso de cámara',
        'Cuadra usa la cámara solo para fotografiar tickets y fotos del grupo. Puedes activarla en los ajustes del teléfono.',
        [
          { text: 'Ahora no', style: 'cancel' },
          { text: 'Abrir ajustes', onPress: () => void Linking.openSettings() },
        ],
      );
      return;
    }
    try {
      const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.7, exif: false });
      if (result.canceled) return;
      accept(result.assets, remaining);
    } catch {
      Alert.alert('No se pudo abrir la cámara', 'Inténtalo de nuevo en un momento.');
    }
  }

  async function fromLibrary(remaining: number): Promise<void> {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert(
        'Permiso de fotos',
        'Cuadra necesita ver tus fotos para adjuntar el ticket. Puedes activarlo en los ajustes del teléfono.',
        [
          { text: 'Ahora no', style: 'cancel' },
          { text: 'Abrir ajustes', onPress: () => void Linking.openSettings() },
        ],
      );
      return;
    }
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.7,
        allowsMultipleSelection: true,
        selectionLimit: Math.min(remaining, MAX_RECEIPTS),
      });
      if (result.canceled) return;
      accept(result.assets, remaining);
    } catch {
      Alert.alert('No se pudieron abrir tus fotos', 'Inténtalo de nuevo en un momento.');
    }
  }

  function addTicket(): void {
    if (disabled) return;
    const remaining = MAX_RECEIPTS - entries.length;
    if (remaining <= 0) {
      Alert.alert('Ya hay 10 tickets', 'Un movimiento puede tener hasta 10. Quita alguno para añadir otro.');
      return;
    }
    if (offline) {
      Alert.alert('Sin conexión', 'Necesitas conexión para subir los tickets.');
      return;
    }
    presentActions({
      title: 'Añadir ticket',
      message: 'Adjunta una foto del ticket o de la factura.',
      actions: [
        { label: 'Hacer foto', onPress: () => void fromCamera(remaining) },
        { label: 'Elegir de la galería', onPress: () => void fromLibrary(remaining) },
      ],
    });
  }

  function remove(key: string): void {
    haptics.selection();
    setEntries((current) => current.filter((entry) => entry.key !== key));
  }

  const footer = offline
    ? 'Los tickets guardados se ven cuando vuelva la conexión. Para subir uno hace falta conexión.'
    : 'Hasta 10 fotos por movimiento. Se ven en el detalle del movimiento.';

  return (
    <Section header="Tickets" footer={footer}>
      {entries.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.strip}
          accessibilityRole="none"
        >
          {entries.map((entry, index) => {
            const source = entry.attachmentId ? attachmentUrl(entry.attachmentId) : entry.uri;
            return (
              <View key={entry.key} style={styles.thumbWrap}>
                <Pressable
                  onPress={() => {
                    if (entry.status === 'saved' && entry.attachmentId) {
                      router.push(`/g/${gid}/receipt/${entry.attachmentId}`);
                    }
                  }}
                  disabled={entry.status !== 'saved'}
                  accessibilityRole="button"
                  accessibilityLabel={`Ticket ${index + 1}`}
                  accessibilityHint={entry.status === 'saved' ? 'Abrir a pantalla completa' : undefined}
                >
                  <Image
                    source={source ? { uri: source } : undefined}
                    style={styles.thumb}
                    contentFit="cover"
                    transition={150}
                  />
                  {entry.status === 'uploading' ? (
                    <View style={styles.overlay}>
                      <ActivityIndicator color="#FFFFFF" />
                    </View>
                  ) : null}
                  {entry.status === 'error' ? (
                    <Pressable
                      onPress={() => void startUpload(entry)}
                      accessibilityRole="button"
                      accessibilityLabel={`Reintentar la subida del ticket ${index + 1}`}
                      style={[styles.overlay, styles.overlayError]}
                    >
                      <Icon ios="arrow.clockwise" android="refresh" size={22} color="#FFFFFF" />
                    </Pressable>
                  ) : null}
                </Pressable>
                {disabled ? null : (
                  <Pressable
                    onPress={() => remove(entry.key)}
                    hitSlop={10}
                    accessibilityRole="button"
                    accessibilityLabel={`Quitar el ticket ${index + 1}`}
                    style={styles.remove}
                  >
                    <Icon ios="xmark" android="close" size={11} color="#FFFFFF" />
                  </Pressable>
                )}
              </View>
            );
          })}
        </ScrollView>
      ) : null}
      {disabled ? null : (
        <Row
          title="Añadir ticket"
          leading={<Icon ios="camera" android="photo_camera" size={20} color={colors.tint} />}
          action
          onPress={addTicket}
          disabled={offline}
          accessibilityLabel="Añadir ticket"
          accessibilityHint={offline ? 'Necesitas conexión para subir tickets' : 'Haz una foto o elige una de la galería'}
        />
      )}
    </Section>
  );
}

const THUMB = Platform.OS === 'web' ? 72 : 84;

const styles = StyleSheet.create({
  strip: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  thumbWrap: { width: THUMB, height: THUMB },
  thumb: { width: THUMB, height: THUMB, borderRadius: radius.sm, backgroundColor: '#00000014' },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: radius.sm,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  overlayError: { backgroundColor: 'rgba(215,0,21,0.55)' },
  remove: {
    position: 'absolute',
    top: -6,
    right: -6,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
