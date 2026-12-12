// "Para que conteste tu Claude": what the assistant needs in order to answer, shown from
// the waiting bubble and from the chat header. The API key option exists in the product
// plan but not yet: it is listed as "Próximamente" so the answer is complete.

import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, Button, Icon, Row, Section } from '@/components/ui';
import { radius, spacing, useTheme } from '@/theme';

export interface HelpSheetProps {
  visible: boolean;
  onClose: () => void;
}

export function HelpSheet({ visible, onClose }: HelpSheetProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable
        style={styles.backdrop}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Cerrar la ayuda"
      />
      <View
        accessibilityViewIsModal
        style={[styles.sheet, { backgroundColor: colors.background, paddingBottom: Math.max(insets.bottom, spacing.md) }]}
      >
        <View style={[styles.grabber, { backgroundColor: colors.tertiaryLabel }]} />
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <View style={styles.head}>
            <Icon ios="bubble.left.and.text.bubble.right" android="chat" size={26} color={colors.tint} />
            <AppText variant="title3" accessibilityRole="header" style={styles.flex1}>
              Para que conteste tu Claude
            </AppText>
          </View>
          <AppText color="secondary">
            Tus mensajes se quedan esperando hasta que tu propio Claude lee la conversación del grupo y contesta. No
            hay nadie más viendo lo que escribes.
          </AppText>

          <Section
            header="Cómo activarlo"
            footer="Los avisos llegan a tu ordenador: cuando escribes algo en Cuadra, Claude se entera y responde en segundos."
          >
            <Row
              title="Abre Claude Code con el MCP de Cuadra"
              subtitle="Con los avisos activados contesta solo, sin que tengas que pedírselo."
              leading={<Icon ios="terminal" android="terminal" size={20} color={colors.tint} />}
              accessibilityLabel="Abre Claude Code con el MCP de Cuadra, con los avisos activados"
            />
            <Row
              title="Pon tu API key en Ajustes"
              subtitle="Para que Cuadra pregunte a Claude sin abrir nada."
              leading={<Icon ios="key.fill" android="key" size={20} color={colors.secondaryLabel} />}
              value={
                <AppText variant="footnote" color="secondary">
                  Próximamente
                </AppText>
              }
              accessibilityLabel="Pon tu API key en Ajustes. Próximamente"
            />
          </Section>

          <Section header="Mientras esperas" footer="Puedes seguir apuntando gastos a mano desde el grupo: el asistente es un atajo, no el único camino.">
            <Row
              title="La foto y el texto quedan guardados"
              subtitle="Cuando Claude conteste, la respuesta aparece aquí con el gasto ya relleno."
              leading={<Icon ios="clock" android="schedule" size={20} color={colors.tint} />}
              accessibilityLabel="La foto y el texto quedan guardados hasta que Claude conteste"
            />
          </Section>

          <View style={styles.actions}>
            <Button title="Entendido" onPress={onClose} />
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: '88%',
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    paddingTop: spacing.sm,
  },
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: 3, marginBottom: spacing.sm },
  content: { paddingBottom: spacing.md, gap: spacing.sm },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.xl },
  flex1: { flex: 1 },
  actions: { paddingHorizontal: spacing.xl, paddingTop: spacing.md },
});
