// "¿Quién eres?" question, asked once per group and reachable again by tapping the
// balance card. A bottom card doubles as the member picker sheet: pick yourself, create
// your own name, or just look around.

import { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, Avatar, Button, Row, Section, TextField } from '@/components/ui';
import { ApiError } from '@/lib/api';
import type { Member } from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { radius, SCREEN_MARGIN, spacing, useTheme } from '@/theme';

export interface MemberPickerSheetProps {
  visible: boolean;
  members: Member[];
  /** undefined = nothing chosen yet, '' = just looking. */
  selectedId: string | undefined;
  onSelect: (memberId: string) => void;
  /** Adds a member to the group and makes it me; rejects with an ApiError. */
  onCreateMember: (name: string) => Promise<Member>;
  /** Closes the sheet keeping whoever I am (backdrop, cancel). */
  onDismiss: () => void;
  /** "Solo estoy mirando": closes and makes sure I have no balance here. */
  onLookAround: () => void;
}

export function MemberPickerSheet({
  visible,
  members,
  selectedId,
  onSelect,
  onCreateMember,
  onDismiss,
  onLookAround,
}: MemberPickerSheetProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const active = members.filter((member) => !member.archived);

  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Every time the sheet opens it starts clean, so a failed attempt does not leak over.
  useEffect(() => {
    if (visible) return;
    setCreating(false);
    setName('');
    setSaving(false);
    setError(null);
  }, [visible]);

  const create = async () => {
    const clean = name.trim();
    if (clean === '') {
      setError('Escribe tu nombre.');
      haptics.error();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const member = await onCreateMember(clean);
      haptics.success();
      setName('');
      setCreating(false);
      onSelect(member.id);
    } catch (e) {
      haptics.error();
      setError(e instanceof ApiError ? e.message : 'No se pudo añadir tu nombre. Inténtalo otra vez.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onDismiss}>
      <KeyboardAvoidingView
        style={styles.fill}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable
          style={[StyleSheet.absoluteFill, styles.backdrop]}
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel="Cerrar"
        />
        <View
          accessibilityViewIsModal
          style={[
            styles.sheet,
            { backgroundColor: colors.background, paddingBottom: insets.bottom + spacing.lg },
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: colors.tertiaryLabel }]} />
          <AppText variant="title3" align="center" accessibilityRole="header">
            ¿Quién eres?
          </AppText>
          <AppText variant="subheadline" color="secondary" align="center" style={styles.lead}>
            Así Cuadra te enseña lo que te toca a ti. Puedes cambiarlo cuando quieras tocando tu saldo.
          </AppText>

          <ScrollView
            style={{ flexShrink: 1 }}
            contentContainerStyle={styles.list}
            keyboardShouldPersistTaps="handled"
          >
            {creating ? (
              <Section header="Tu nombre" footer="Aparecerá en el grupo y podrás cambiarlo después.">
                <TextField
                  value={name}
                  onChangeText={(text) => {
                    setName(text);
                    setError(null);
                  }}
                  placeholder="Tu nombre"
                  autoFocus
                  autoCapitalize="words"
                  returnKeyType="done"
                  maxLength={40}
                  editable={!saving}
                  onSubmitEditing={() => void create()}
                  accessibilityLabel="Tu nombre"
                />
                <Row
                  title={saving ? 'Añadiendo…' : 'Añadirme al grupo'}
                  action
                  disabled={saving}
                  onPress={() => void create()}
                  accessibilityLabel="Añadirme al grupo"
                />
                <Row
                  title="Cancelar"
                  disabled={saving}
                  onPress={() => {
                    setCreating(false);
                    setName('');
                    setError(null);
                  }}
                  accessibilityLabel="Cancelar"
                />
              </Section>
            ) : (
              <Section separatorInset={64}>
                {active.map((member) => (
                  <Row
                    key={member.id}
                    title={member.name}
                    leading={<Avatar member={member} />}
                    checked={selectedId === member.id}
                    onPress={() => onSelect(member.id)}
                    accessibilityLabel={
                      selectedId === member.id ? `${member.name}, eres tú` : `Soy ${member.name}`
                    }
                  />
                ))}
              </Section>
            )}

            {error !== null && creating ? (
              <AppText variant="footnote" color="negative" style={styles.error}>
                {error}
              </AppText>
            ) : null}

            {creating ? null : (
              <Section>
                <Row
                  title="Soy nuevo: añadir mi nombre"
                  action
                  onPress={() => {
                    haptics.selection();
                    setCreating(true);
                  }}
                  accessibilityLabel="Soy nuevo: añadir mi nombre"
                  accessibilityHint="Crea una persona nueva en el grupo y te asigna su saldo"
                />
              </Section>
            )}

            <Section>
              <Row
                title="Solo estoy mirando"
                subtitle="Ver el grupo sin saldo propio"
                action
                checked={selectedId === ''}
                onPress={onLookAround}
                accessibilityLabel="Solo estoy mirando"
                accessibilityHint="No muestra tu saldo en este grupo"
              />
            </Section>

            {creating ? null : (
              <Button
                title="Cerrar"
                variant="tinted"
                onPress={onDismiss}
                style={styles.close}
              />
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    maxHeight: '88%',
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.lg,
  },
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 5,
    borderRadius: 3,
    marginBottom: spacing.md,
    opacity: 0.5,
  },
  lead: { marginTop: spacing.xs, marginHorizontal: SCREEN_MARGIN + spacing.lg, marginBottom: spacing.xs },
  list: { paddingBottom: spacing.xs },
  close: { marginHorizontal: SCREEN_MARGIN, marginTop: spacing.xl },
  error: { marginHorizontal: SCREEN_MARGIN + spacing.lg, marginTop: spacing.sm },
});
