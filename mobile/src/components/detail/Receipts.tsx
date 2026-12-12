// Receipt thumbnails («tickets») of a transaction: a horizontal strip that opens the
// full-screen viewer.

import { Image } from 'expo-image';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppText, Icon } from '@/components/ui';
import { MIN_TOUCH, radius, spacing, useTheme } from '@/theme';

export interface ReceiptsProps {
  receipts: string[];
  /** URL of each attachment id. */
  urlOf: (attachmentId: string) => string;
  onOpen: (attachmentId: string) => void;
}

export function Receipts({ receipts, urlOf, onOpen }: ReceiptsProps) {
  const { colors } = useTheme();
  if (receipts.length === 0) return null;

  return (
    <View style={styles.block}>
      <View style={styles.head}>
        <Icon ios="paperclip" android="attach_file" size={15} color={colors.secondaryLabel} />
        <AppText variant="footnote" color="secondary" accessibilityRole="header">
          Tickets
        </AppText>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
        {receipts.map((attachmentId, index) => (
          <Pressable
            key={attachmentId}
            onPress={() => onOpen(attachmentId)}
            accessibilityRole="button"
            accessibilityLabel={`Abrir el ticket ${index + 1} de ${receipts.length}`}
            style={({ pressed }) => [styles.thumb, { backgroundColor: colors.fill, opacity: pressed ? 0.7 : 1 }]}
          >
            <Image
              source={{ uri: urlOf(attachmentId) }}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              transition={120}
              accessibilityIgnoresInvertColors
            />
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  block: { marginTop: spacing.xl, gap: spacing.sm },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, marginHorizontal: spacing.xl },
  strip: { paddingHorizontal: spacing.xl, gap: spacing.sm },
  thumb: {
    width: 92,
    height: 92,
    borderRadius: radius.md,
    overflow: 'hidden',
    minHeight: MIN_TOUCH,
  },
});
