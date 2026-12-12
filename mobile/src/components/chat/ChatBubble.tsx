// One message of the "Asistente" chat, iMessage style: mine on the right in the tint,
// the assistant on the left in the card colour, photos as thumbnails that open the ticket
// viewer and the expense drafts of a reply as cards underneath.

import { Image } from 'expo-image';
import { Pressable, StyleSheet, View } from 'react-native';

import { DraftCard } from './DraftCard';
import { AppText, Icon } from '@/components/ui';
import type { ChatMessage, CurrencyCode, Member } from '@/lib/domain';
import { radius, spacing, useTheme } from '@/theme';

/** "14:05" in the device time zone. */
export function timeOf(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export interface ChatBubbleProps {
  message: ChatMessage;
  /** Written by me (right side, tint). */
  mine: boolean;
  members: Member[];
  currency: CurrencyCode;
  attachmentUrl: (aid: string) => string;
  onOpenPhoto: (aid: string) => void;
  onReviewDraft: (index: number) => void;
  onOpenTransaction: (tid: string) => void;
  /** Sends a message whose upload failed again. */
  onResend: () => void;
  /** Time under the last bubble of a run of messages, or null. */
  time: string | null;
}

export function ChatBubble({
  message,
  mine,
  members,
  currency,
  attachmentUrl,
  onOpenPhoto,
  onReviewDraft,
  onOpenTransaction,
  onResend,
  time,
}: ChatBubbleProps) {
  const { colors } = useTheme();
  const failed = message.status === 'error';
  const wide = message.drafts.length > 0 || message.attachmentIds.length > 1;
  const hasBody = message.text.trim() !== '' || message.attachmentIds.length > 0;

  const label = [
    mine ? 'Tú' : 'Asistente',
    message.text.trim(),
    message.attachmentIds.length > 0 ? `${message.attachmentIds.length} fotos` : '',
    time ? `a las ${time}` : '',
  ]
    .filter((part) => part !== '')
    .join('. ');

  return (
    <View style={[styles.row, mine ? styles.rowMine : styles.rowStart]}>
      <View style={[styles.column, mine ? styles.columnMine : styles.columnStart]}>
        {hasBody ? (
          <View
            accessible={message.drafts.length === 0}
            accessibilityLabel={label}
            style={[
              styles.bubble,
              wide ? styles.wide : null,
              mine ? { backgroundColor: colors.tint, borderBottomRightRadius: 6 } : { backgroundColor: colors.card, borderBottomLeftRadius: 6 },
              failed ? { opacity: 0.7 } : null,
            ]}
          >
            {message.attachmentIds.length > 0 ? (
              <View style={styles.photos}>
                {message.attachmentIds.map((aid, index) => (
                  <Pressable
                    key={aid}
                    onPress={() => onOpenPhoto(aid)}
                    accessibilityRole="imagebutton"
                    accessibilityLabel={`Ver la foto ${index + 1} del ticket`}
                    style={({ pressed }) => (pressed ? styles.pressed : null)}
                  >
                    <Image
                      source={{ uri: attachmentUrl(aid) }}
                      style={styles.photo}
                      contentFit="cover"
                      transition={150}
                    />
                  </Pressable>
                ))}
              </View>
            ) : null}
            {message.text.trim() !== '' ? (
              <AppText color={mine ? 'onTint' : 'label'} style={styles.text} selectable>
                {message.text}
              </AppText>
            ) : null}
          </View>
        ) : null}

        {message.drafts.map((draft, index) => (
          <DraftCard
            key={`${message.id}-draft-${index}`}
            draft={draft}
            members={members}
            currency={currency}
            savedTransactionIds={message.transactionIds}
            onReview={() => onReviewDraft(index)}
            onOpenTransaction={onOpenTransaction}
          />
        ))}

        {failed ? (
          <Pressable
            onPress={onResend}
            accessibilityRole="button"
            accessibilityLabel="Mensaje sin enviar. Toca para reintentar"
            hitSlop={8}
            style={({ pressed }) => [styles.failed, pressed ? styles.pressed : null]}
          >
            <Icon ios="exclamationmark.circle" android="error" size={13} color={colors.negative} />
            <AppText variant="caption1" color="negative">
              No se pudo enviar · Toca para reintentar
            </AppText>
          </Pressable>
        ) : time ? (
          <AppText variant="caption2" color="tertiary" style={[styles.time, mine ? styles.timeMine : null]}>
            {time}
          </AppText>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', paddingHorizontal: spacing.lg, marginTop: spacing.xs },
  rowMine: { justifyContent: 'flex-end' },
  rowStart: { justifyContent: 'flex-start' },
  column: { maxWidth: '86%', gap: 6 },
  columnMine: { alignItems: 'flex-end' },
  columnStart: { alignItems: 'flex-start' },
  bubble: {
    borderRadius: 18,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    gap: spacing.sm,
    minWidth: 44,
  },
  wide: { maxWidth: '100%' },
  photos: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  photo: { width: 148, height: 148, borderRadius: radius.sm, backgroundColor: '#00000018' },
  text: { flexShrink: 1 },
  time: { marginTop: 1, paddingHorizontal: 2 },
  timeMine: { textAlign: 'right' },
  failed: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingHorizontal: 2 },
  pressed: { opacity: 0.7 },
});
