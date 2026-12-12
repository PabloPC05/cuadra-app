// Editor for one custom category: emoji, name (max 30) and colour. The key is generated
// here ("c_" + randomId) and never changes, so old movements keep their category when the
// name is edited.

import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Sheet } from './Sheet';
import { AppText, Button, Icon } from '@/components/ui';
import { MEMBER_COLORS, randomId, type Category } from '@/lib/domain';
import { radius, spacing, typography, useTheme } from '@/theme';

/** Emojis offered for custom categories (Settle Up style: recognisable at a glance). */
export const CATEGORY_EMOJIS: readonly string[] = [
  '🏷️', '🍽️', '🛒', '🍻', '☕️', '🍕', '🚕', '⛽️',
  '🏨', '🎟️', '🛍️', '🏠', '💡', '💊', '🎁', '⚽️',
  '📦', '🎬', '🎮', '📚', '🐶', '🚗', '✈️', '🏖️',
  '🎉', '💼', '🔧', '🧾',
];

/** Eight swatches reused from the group palette, so charts stay consistent. */
const COLORS: readonly string[] = MEMBER_COLORS.slice(0, 8);

const LABEL_MAX = 30;

export interface CategorySheetProps {
  visible: boolean;
  /** Category being edited, or null to create one. */
  category: Category | null;
  busy?: boolean;
  onSave: (category: Category) => void;
  onDelete?: (category: Category) => void;
  onClose: () => void;
}

export function CategorySheet({ visible, category, busy, onSave, onDelete, onClose }: CategorySheetProps) {
  const { colors } = useTheme();
  const [emoji, setEmoji] = useState('🏷️');
  const [label, setLabel] = useState('');
  const [color, setColor] = useState(COLORS[0] ?? '#e8590c');

  useEffect(() => {
    if (!visible) return;
    setEmoji(category?.emoji || '🏷️');
    setLabel(category?.label ?? '');
    setColor(category?.color ?? COLORS[0] ?? '#e8590c');
  }, [visible, category]);

  const name = label.trim();
  const error = name.length === 0 ? 'Escribe un nombre.' : name.length > LABEL_MAX ? `Máximo ${LABEL_MAX} caracteres.` : null;

  const submit = () => {
    if (error) return;
    onSave({
      key: category?.key ?? `c_${randomId(6)}`,
      label: name,
      emoji: emoji || '🏷️',
      color,
    });
  };

  return (
    <Sheet
      visible={visible}
      title={category ? 'Editar categoría' : 'Nueva categoría'}
      onClose={onClose}
      footer={
        <>
          {category && onDelete ? (
            <Button
              title="Eliminar"
              variant="destructive"
              onPress={() => onDelete(category)}
              disabled={busy}
              style={{ flex: 1 }}
            />
          ) : (
            <Button title="Cancelar" variant="tinted" onPress={onClose} disabled={busy} style={{ flex: 1 }} />
          )}
          <Button
            title={category ? 'Guardar' : 'Añadir'}
            onPress={submit}
            disabled={!!error}
            loading={busy}
            style={{ flex: 1 }}
          />
        </>
      }
    >
      <TextInput
        value={label}
        onChangeText={setLabel}
        placeholder="Nombre de la categoría"
        placeholderTextColor={colors.tertiaryLabel}
        selectionColor={colors.tint}
        maxLength={LABEL_MAX}
        returnKeyType="done"
        accessibilityLabel="Nombre de la categoría"
        style={[typography.body, styles.input, { color: colors.label, backgroundColor: colors.fill }]}
      />
      {error && name.length > 0 ? (
        <AppText variant="footnote" color="negative">
          {error}
        </AppText>
      ) : null}

      <AppText variant="footnote" color="secondary">
        Icono
      </AppText>
      <ScrollView style={styles.emojiBox} contentContainerStyle={styles.emojiGrid} keyboardShouldPersistTaps="handled">
        {CATEGORY_EMOJIS.map((option) => {
          const selected = option === emoji;
          return (
            <Pressable
              key={option}
              onPress={() => setEmoji(option)}
              accessibilityRole="button"
              accessibilityLabel={option}
              accessibilityState={{ selected }}
              style={({ pressed }) => [
                styles.emojiCell,
                {
                  backgroundColor: selected ? colors.tintSoft : colors.cardElevated,
                  borderColor: selected ? colors.tint : 'transparent',
                  opacity: pressed ? 0.6 : 1,
                },
              ]}
            >
              <Text style={styles.emoji}>{option}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <AppText variant="footnote" color="secondary">
        Color
      </AppText>
      <View style={styles.colors}>
        {COLORS.map((option) => {
          const selected = option === color;
          return (
            <Pressable
              key={option}
              onPress={() => setColor(option)}
              accessibilityRole="button"
              accessibilityLabel={`Color ${option}`}
              accessibilityState={{ selected }}
              style={({ pressed }) => [
                styles.swatch,
                {
                  backgroundColor: option,
                  borderColor: selected ? colors.label : 'transparent',
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              {selected ? <Icon ios="checkmark" android="check" size={16} color="#FFFFFF" /> : null}
            </Pressable>
          );
        })}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  input: {
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    minHeight: 44,
  },
  emojiBox: { maxHeight: 132 },
  emojiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  emojiCell: {
    width: 44,
    height: 44,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emoji: { fontSize: 22, lineHeight: 28 },
  colors: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  swatch: {
    width: 40,
    height: 40,
    borderRadius: radius.sm,
    borderWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
