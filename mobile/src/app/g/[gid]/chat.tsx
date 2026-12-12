// "Asistente": my private conversation with Claude inside the group. I write (or dictate
// with the keyboard microphone) and send photos of tickets; the message stays pending until
// my own Claude Code, connected through Cuadra's MCP, answers. Replies may carry expense
// drafts, which open the confirmation form (draft.tsx) before anything is saved.

import * as ImagePicker from 'expo-image-picker';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ChatBubble, timeOf } from '@/components/chat/ChatBubble';
import { Composer, type ComposerPhoto } from '@/components/chat/Composer';
import { HelpSheet } from '@/components/chat/HelpSheet';
import { AppText, Banner, Button, EmptyState, HeaderButton, Icon } from '@/components/ui';
import { presentActions } from '@/components/ui/ActionSheet';
import { dayLabel } from '@/lib/dates';
import type { ChatMessage } from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { useChat, useGroup } from '@/lib/store';
import { radius, spacing, useTheme } from '@/theme';

/** Most photos in one message (the server keeps the same limit for the drafts). */
const MAX_PHOTOS = 10;
/** Two messages closer than this share one time label. */
const TIME_RUN_MS = 5 * 60 * 1000;

/** Route params arrive as a string, or as an array when the URL repeats them. */
function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

type ChatRow =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'message'; key: string; message: ChatMessage; time: string | null };

/** Messages grouped under a day header, with the time only on the last of a run. */
function buildRows(messages: ChatMessage[]): ChatRow[] {
  const rows: ChatRow[] = [];
  messages.forEach((message, index) => {
    const day = message.createdAt.slice(0, 10);
    const previous = index > 0 ? messages[index - 1] : null;
    if (!previous || previous.createdAt.slice(0, 10) !== day) {
      rows.push({ kind: 'day', key: `day-${day}-${index}`, label: dayLabel(day) });
    }
    const next = messages[index + 1] ?? null;
    const sameRun =
      next !== null &&
      next.role === message.role &&
      next.createdAt.slice(0, 10) === day &&
      attachmentRun(message) === attachmentRun(next) &&
      new Date(next.createdAt).getTime() - new Date(message.createdAt).getTime() < TIME_RUN_MS;
    rows.push({ kind: 'message', key: message.id, message, time: sameRun ? null : timeOf(message.createdAt) });
  });
  return rows;
}

/** Photos make a message tall: it starts its own run so the time stays readable. */
function attachmentRun(message: ChatMessage): string {
  return `${message.attachmentIds.length > 0 ? 'photos' : 'text'}:${message.drafts.length > 0 ? 'drafts' : ''}`;
}

export default function ChatScreen() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ gid?: string | string[] }>();
  const gid = first(params.gid);

  const groupState = useGroup(gid, { live: false });
  const { group, meId, loading, notFound, error: groupError, offline, readOnly, archived, refresh } = groupState;
  const chat = useChat(gid);

  const [text, setText] = useState('');
  const [photos, setPhotos] = useState<ComposerPhoto[]>([]);
  const [helpOpen, setHelpOpen] = useState(false);
  const listRef = useRef<FlatList<ChatRow>>(null);
  const photoSeed = useRef(0);
  const uploading = useRef(false);
  uploading.current = photos.some((photo) => photo.status === 'uploading');

  // Opened from a link: the group screen underneath may not have loaded the members yet.
  const fetchedGroup = useRef(false);
  useEffect(() => {
    if (!gid || group || loading || notFound || fetchedGroup.current) return;
    fetchedGroup.current = true;
    void refresh();
  }, [gid, group, loading, notFound, refresh]);

  const rows = useMemo(() => buildRows(chat.messages), [chat.messages]);
  const currency = group?.currency ?? 'EUR';
  const members = group?.members ?? [];

  const disabledReason = !meId
    ? 'Elige quién eres en el grupo para hablar con el asistente.'
    : readOnly
      ? 'Este enlace es de solo lectura: no puedes escribir al asistente.'
      : archived
        ? 'El grupo está archivado: restáuralo para escribir al asistente.'
        : offline
          ? 'Sin conexión: el asistente necesita internet.'
          : null;

  const scrollToEnd = useCallback((animated: boolean) => {
    setTimeout(() => listRef.current?.scrollToEnd({ animated }), 60);
  }, []);

  // ------------------------------------------------------------------ photos

  const startUpload = useCallback(
    async (key: string, uri: string, mimeType: string) => {
      setPhotos((current) =>
        current.map((photo) => (photo.key === key ? { ...photo, status: 'uploading' } : photo)),
      );
      try {
        const attachment = await chat.uploadPhoto(uri, mimeType);
        setPhotos((current) =>
          current.map((photo) =>
            photo.key === key ? { ...photo, status: 'saved', attachmentId: attachment.id, uri: undefined } : photo,
          ),
        );
        haptics.success();
      } catch {
        setPhotos((current) => current.map((photo) => (photo.key === key ? { ...photo, status: 'error' } : photo)));
        haptics.error();
      }
    },
    [chat],
  );

  const accept = useCallback(
    (assets: ImagePicker.ImagePickerAsset[]) => {
      const created = assets.slice(0, MAX_PHOTOS - photos.length).map((asset) => {
        photoSeed.current += 1;
        return {
          key: `photo-${photoSeed.current}`,
          uri: asset.uri,
          mimeType: asset.mimeType ?? 'image/jpeg',
          status: 'uploading' as const,
        };
      });
      if (created.length === 0) return;
      setPhotos((current) => [...current, ...created]);
      for (const entry of created) {
        void startUpload(entry.key, entry.uri ?? '', entry.mimeType);
      }
      scrollToEnd(true);
    },
    [photos.length, scrollToEnd, startUpload],
  );

  async function fromCamera(): Promise<void> {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      Alert.alert(
        'Permiso de cámara',
        'Cuadra usa la cámara para fotografiar tickets. Puedes activarla en los ajustes del teléfono.',
        [
          { text: 'Ahora no', style: 'cancel' },
          { text: 'Abrir ajustes', onPress: () => void Linking.openSettings() },
        ],
      );
      return;
    }
    try {
      const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.7, exif: false });
      if (!result.canceled) accept(result.assets);
    } catch {
      Alert.alert('No se pudo abrir la cámara', 'Inténtalo de nuevo en un momento.');
    }
  }

  async function fromLibrary(): Promise<void> {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert(
        'Permiso de fotos',
        'Cuadra necesita ver tus fotos para mandar el ticket al asistente. Puedes activarlo en los ajustes del teléfono.',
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
        selectionLimit: Math.max(1, MAX_PHOTOS - photos.length),
      });
      if (!result.canceled) accept(result.assets);
    } catch {
      Alert.alert('No se pudieron abrir tus fotos', 'Inténtalo de nuevo en un momento.');
    }
  }

  function addPhoto(): void {
    if (disabledReason !== null) {
      haptics.error();
      Alert.alert('No puedes enviar fotos ahora', disabledReason);
      return;
    }
    if (photos.length >= MAX_PHOTOS) {
      Alert.alert('Ya hay 10 fotos', 'Un mensaje puede llevar hasta 10. Quita alguna para añadir otra.');
      return;
    }
    presentActions({
      title: 'Enviar una foto',
      message: 'El ticket, la factura o lo que quieras enseñarle.',
      actions: [
        { label: 'Hacer foto', onPress: () => void fromCamera() },
        { label: 'Elegir de la galería', onPress: () => void fromLibrary() },
      ],
    });
  }

  // ------------------------------------------------------------------ sending

  async function onSend(): Promise<void> {
    if (disabledReason !== null) {
      haptics.error();
      Alert.alert('No puedes escribir ahora', disabledReason);
      return;
    }
    const ids = photos
      .filter((photo): photo is ComposerPhoto & { attachmentId: string } => photo.status === 'saved' && !!photo.attachmentId)
      .map((photo) => photo.attachmentId);
    if (text.trim() === '' && ids.length === 0) return;
    const body = text;
    setText('');
    setPhotos([]);
    await chat.send(body, ids);
    scrollToEnd(true);
  }

  const reviewDraft = useCallback(
    (message: ChatMessage, index: number) => {
      haptics.selection();
      router.push(`/g/${gid}/draft?mid=${encodeURIComponent(message.id)}&i=${index}`);
    },
    [gid],
  );

  // ------------------------------------------------------------------ render

  const headerRight = useCallback(
    () => (
      <HeaderButton
        title="Cómo funciona"
        onPress={() => {
          haptics.selection();
          setHelpOpen(true);
        }}
        icon={{ ios: 'info.circle', android: 'info' }}
      />
    ),
    [],
  );

  const screenOptions = useMemo(
    () => ({ title: 'Asistente', headerRight }),
    [headerRight],
  );

  if (!gid) {
    return (
      <>
        <Stack.Screen options={{ title: 'Asistente' }} />
        <View style={[styles.center, { backgroundColor: colors.background }]}>
          <EmptyState emoji="🕳️" title="Este grupo no existe o el enlace no es válido" />
        </View>
      </>
    );
  }

  if (!group) {
    return (
      <>
        <Stack.Screen options={{ title: 'Asistente' }} />
        <View style={[styles.center, { backgroundColor: colors.background }]}>
          {notFound ? (
            <EmptyState
              emoji="🕳️"
              title="Este grupo no existe"
              message="Revisa el enlace que has abierto."
              action={<Button title="Volver" variant="tinted" onPress={() => router.replace('/')} />}
            />
          ) : groupError && !loading ? (
            <EmptyState
              emoji="📡"
              title="No se pudo cargar el grupo"
              message={groupError}
              action={<Button title="Reintentar" variant="tinted" onPress={() => void refresh()} />}
            />
          ) : (
            <ActivityIndicator color={colors.tint} accessibilityLabel="Cargando el grupo" />
          )}
        </View>
      </>
    );
  }

  const listHeader =
    chat.error !== null ? (
      <View style={styles.notice}>
        <Banner
          tone="warning"
          icon={{ ios: 'exclamationmark.triangle.fill', android: 'warning' }}
          text={chat.error}
        />
        <View style={styles.retryRow}>
          <Button title="Reintentar" size="small" variant="tinted" onPress={() => void chat.reload()} />
        </View>
      </View>
    ) : disabledReason !== null && chat.messages.length > 0 ? (
      <View style={styles.notice}>
        <Banner tone="info" icon={{ ios: 'info.circle', android: 'info' }} text={disabledReason} />
      </View>
    ) : null;

  const empty = chat.loading ? (
    <View style={styles.emptyLoading}>
      <ActivityIndicator color={colors.tint} />
    </View>
  ) : (
    <View style={styles.examples}>
      {!meId ? (
        <View style={[styles.examplesCard, styles.memberCard, { backgroundColor: colors.card }]}>
          <AppText variant="title3" accessibilityRole="header">
            ¿Quién eres en este grupo?
          </AppText>
          <AppText color="secondary">
            Hay una conversación por persona: elige tu nombre en el grupo y vuelve para hablar con el asistente.
          </AppText>
          <Button
            title="Volver al grupo"
            variant="tinted"
            onPress={() => {
              if (router.canGoBack()) router.back();
              else router.replace(`/g/${gid}`);
            }}
          />
        </View>
      ) : null}
      <View style={[styles.examplesCard, { backgroundColor: colors.card }]}>
        <View style={styles.examplesHead}>
          <Icon ios="sparkles" android="auto_awesome" size={24} color={colors.tint} />
          <AppText variant="title3" accessibilityRole="header" style={styles.flex1}>
            Tu asistente de gastos
          </AppText>
        </View>
        <AppText color="secondary">
          Cuéntale lo que habéis gastado, con tus palabras o con una foto del ticket. Te propondrá el gasto y tú lo
          confirmas antes de guardarlo.
        </AppText>
        <AppText variant="footnote" color="secondary">
          Contesta tu propio Claude, el que tengas abierto con el MCP de Cuadra.
        </AppText>
        {EXAMPLE_PROMPTS.map((prompt) => (
          <Pressable
            key={prompt.text}
            onPress={() => {
              haptics.selection();
              if (prompt.photo) {
                addPhoto();
                return;
              }
              setText(prompt.text);
            }}
            accessibilityRole="button"
            accessibilityLabel={prompt.text}
            accessibilityHint={prompt.photo ? 'Abre la cámara o la galería' : 'Escribe este ejemplo en el mensaje'}
            style={({ pressed }) => [
              styles.example,
              { borderColor: colors.separator, opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <AppText style={styles.exampleEmoji}>{prompt.emoji}</AppText>
            <AppText variant="subheadline" style={styles.flex1}>
              {prompt.text}
            </AppText>
            <Icon ios="chevron.right" android="chevron_right" size={13} color={colors.tertiaryLabel} />
          </Pressable>
        ))}
        <Pressable
          onPress={() => setHelpOpen(true)}
          accessibilityRole="button"
          accessibilityLabel="Para que conteste tu Claude"
          style={styles.helpLink}
        >
          <AppText variant="subheadline" color="tint">
            Para que conteste tu Claude
          </AppText>
        </Pressable>
      </View>
    </View>
  );

  const waitingBubble = chat.waiting ? (
    <View style={styles.waitingRow}>
      <View style={[styles.waitingBubble, { backgroundColor: colors.card }]} accessibilityRole="summary">
        <View style={styles.waitingHead}>
          <ActivityIndicator size="small" color={colors.tint} />
          <AppText weight="600">Esperando a tu Claude…</AppText>
        </View>
        <AppText variant="footnote" color="secondary">
          Abre Claude Code con el MCP de Cuadra y los avisos; o pon tu API key en Ajustes (próximamente).
        </AppText>
        <Pressable
          onPress={() => setHelpOpen(true)}
          accessibilityRole="link"
          accessibilityLabel="Cómo hago que conteste"
          hitSlop={6}
        >
          <AppText variant="footnote" color="tint">
            Cómo hago que conteste
          </AppText>
        </Pressable>
      </View>
    </View>
  ) : null;

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <Stack.Screen options={screenOptions} />
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={insets.top + 44}
      >
        <FlatList
          ref={listRef}
          data={rows}
          keyExtractor={(row) => row.key}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          onContentSizeChange={() => {
            if (chat.waiting || uploading.current) scrollToEnd(true);
          }}
          ListHeaderComponent={listHeader ?? undefined}
          ListEmptyComponent={empty}
          ListFooterComponent={waitingBubble ?? undefined}
          renderItem={({ item }) =>
            item.kind === 'day' ? (
              <View style={styles.dayRow}>
                <AppText variant="caption1" color="secondary" weight="600">
                  {item.label}
                </AppText>
              </View>
            ) : (
              <ChatBubble
                message={item.message}
                mine={item.message.role === 'user'}
                members={members}
                currency={currency}
                attachmentUrl={groupState.attachmentUrl}
                onOpenPhoto={(aid) => router.push(`/g/${gid}/receipt/${aid}`)}
                onReviewDraft={(index) => reviewDraft(item.message, index)}
                onOpenTransaction={(tid) => router.push(`/g/${gid}/t/${tid}`)}
                onResend={() => void chat.resend(item.message)}
                time={item.time}
              />
            )
          }
        />
        <Composer
          value={text}
          onChangeText={setText}
          onSend={() => void onSend()}
          onAddPhoto={addPhoto}
          photos={photos}
          onRemovePhoto={(key) => setPhotos((current) => current.filter((photo) => photo.key !== key))}
          onRetryPhoto={(key) => {
            const photo = photos.find((entry) => entry.key === key);
            if (photo?.uri) void startUpload(photo.key, photo.uri, photo.mimeType ?? 'image/jpeg');
          }}
          sending={chat.sending}
          disabled={disabledReason !== null}
          disabledReason={disabledReason}
        />
      </KeyboardAvoidingView>
      <HelpSheet visible={helpOpen} onClose={() => setHelpOpen(false)} />
    </View>
  );
}

/** First-run examples: the three prompts of the product brief. */
const EXAMPLE_PROMPTS: readonly { emoji: string; text: string; photo?: boolean }[] = [
  { emoji: '📸', text: 'Hazle una foto al ticket y dime de quién es cada cosa', photo: true },
  { emoji: '🍗', text: 'El pollo es para los 4, la cerveza solo de Dani' },
  { emoji: '⛽', text: 'Ayer pagué 45 € de gasolina con Irene' },
];

const styles = StyleSheet.create({
  screen: { flex: 1 },
  flex: { flex: 1 },
  flex1: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg },
  list: { paddingTop: spacing.sm, paddingBottom: spacing.md, flexGrow: 1 },
  notice: { gap: spacing.xs, marginBottom: spacing.sm },
  retryRow: { paddingHorizontal: spacing.lg, alignItems: 'flex-start' },
  emptyLoading: { paddingVertical: spacing.xxl, alignItems: 'center' },
  examples: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  examplesCard: { borderRadius: radius.lg, padding: spacing.lg, gap: spacing.sm },
  memberCard: { marginBottom: spacing.md },
  examplesHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  example: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  exampleEmoji: { fontSize: 20 },
  helpLink: { minHeight: 44, justifyContent: 'center' },
  dayRow: { alignItems: 'center', paddingVertical: spacing.sm },
  waitingRow: { paddingHorizontal: spacing.lg, paddingTop: spacing.xs, alignItems: 'flex-start' },
  waitingBubble: {
    maxWidth: '86%',
    borderRadius: 18,
    borderBottomLeftRadius: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    gap: 4,
  },
  waitingHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
