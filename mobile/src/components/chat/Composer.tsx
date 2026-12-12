// Composer of the assistant chat: dictated or typed text, ticket photos being uploaded
// (chips with their progress), the camera button and the send button. It sits above the
// keyboard and grows with the text up to three lines.

import { Image } from 'expo-image';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, Icon } from '@/components/ui';
import { haptics } from '@/lib/haptics';
import { MIN_TOUCH, radius, spacing, typography, useTheme } from '@/theme';

export interface ComposerPhoto {
  key: string;
  /** Local URI while it uploads, so the chip shows something right away. */
  uri?: string;
  /** Content type of the local file, for a retry. */
  mimeType?: string;
  attachmentId?: string;
  status: 'uploading' | 'saved' | 'error';
}

export interface ComposerProps {
  value: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  onAddPhoto: () => void;
  photos: ComposerPhoto[];
  onRemovePhoto: (key: string) => void;
  onRetryPhoto: (key: string) => void;
  sending?: boolean;
  /** No member chosen / read-only link: sending is not possible. */
  disabled?: boolean;
  /** Why it is disabled, read out by screen readers. */
  disabledReason?: string | null;
}

export function Composer({
  value,
  onChangeText,
  onSend,
  onAddPhoto,
  photos,
  onRemovePhoto,
  onRetryPhoto,
  sending,
  disabled,
  disabledReason,
}: ComposerProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const uploading = photos.some((photo) => photo.status === 'uploading');
  const canSend = !disabled && !sending && !uploading && (value.trim() !== '' || photos.length > 0);

  return (
    <View
      style={[
        styles.bar,
        {
          backgroundColor: colors.background,
          borderTopColor: colors.separator,
          paddingBottom: Math.max(insets.bottom, spacing.sm),
        },
      ]}
    >
      {photos.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.photoStrip}
          keyboardShouldPersistTaps="handled"
        >
          {photos.map((photo, index) => (
            <View key={photo.key} style={styles.photoWrap}>
              <Image
                source={photo.uri ? { uri: photo.uri } : undefined}
                style={styles.photo}
                contentFit="cover"
                transition={120}
              />
              {photo.status === 'uploading' ? (
                <View style={styles.overlay}>
                  <ActivityIndicator color="#FFFFFF" />
                </View>
              ) : null}
              {photo.status === 'error' ? (
                <Pressable
                  onPress={() => {
                    haptics.selection();
                    onRetryPhoto(photo.key);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Reintentar la subida de la foto ${index + 1}`}
                  style={[styles.overlay, styles.overlayError]}
                >
                  <Icon ios="arrow.clockwise" android="refresh" size={20} color="#FFFFFF" />
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => onRemovePhoto(photo.key)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`Quitar la foto ${index + 1}`}
                style={styles.remove}
              >
                <Icon ios="xmark" android="close" size={11} color="#FFFFFF" />
              </Pressable>
            </View>
          ))}
        </ScrollView>
      ) : null}

      <AppText variant="caption1" color="tertiary" style={styles.dictation}>
        Pulsa 🎤 en el teclado para dictar
      </AppText>

      <View style={styles.row}>
        <Pressable
          onPress={() => {
            haptics.selection();
            onAddPhoto();
          }}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel="Enviar una foto del ticket"
          accessibilityHint="Haz una foto o elige una de la galería"
          accessibilityState={{ disabled: !!disabled }}
          style={({ pressed }) => [styles.sideButton, { opacity: disabled ? 0.35 : pressed ? 0.6 : 1 }]}
        >
          <Icon ios="camera.fill" android="photo_camera" size={24} color={colors.tint} />
        </Pressable>

        <View style={[styles.inputWrap, { backgroundColor: colors.fill }]}>
          <TextInput
            value={value}
            onChangeText={onChangeText}
            multiline
            placeholder="Escribe o dicta lo que has gastado…"
            placeholderTextColor={colors.tertiaryLabel}
            selectionColor={colors.tint}
            editable={!disabled}
            maxLength={1000}
            accessibilityLabel="Mensaje para el asistente"
            accessibilityHint={disabledReason ?? 'Escribe, dicta con el micrófono del teclado o adjunta una foto'}
            style={[typography.body, styles.input, { color: colors.label }]}
          />
        </View>

        <Pressable
          onPress={() => {
            if (!canSend) return;
            haptics.selection();
            onSend();
          }}
          disabled={!canSend}
          accessibilityRole="button"
          accessibilityLabel="Enviar el mensaje"
          accessibilityState={{ disabled: !canSend, busy: !!sending }}
          style={({ pressed }) => [
            styles.send,
            {
              backgroundColor: canSend ? colors.tint : colors.fill,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
        >
          {sending ? (
            <ActivityIndicator color={colors.onTint} />
          ) : (
            <Icon ios="arrow.up" android="arrow_upward" size={20} color={canSend ? colors.onTint : colors.tertiaryLabel} />
          )}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.xs },
  photoStrip: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.xs },
  photoWrap: { width: 60, height: 60 },
  photo: { width: 60, height: 60, borderRadius: radius.sm, backgroundColor: '#00000014' },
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
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dictation: { paddingHorizontal: spacing.lg, paddingBottom: 2 },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.xs,
  },
  sideButton: { width: MIN_TOUCH, height: MIN_TOUCH, alignItems: 'center', justifyContent: 'center' },
  inputWrap: { flex: 1, borderRadius: radius.pill, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, minHeight: MIN_TOUCH, justifyContent: 'center' },
  input: { maxHeight: 108, paddingTop: 0, paddingBottom: 0 },
  send: { width: MIN_TOUCH, height: MIN_TOUCH, borderRadius: MIN_TOUCH / 2, alignItems: 'center', justifyContent: 'center' },
});
