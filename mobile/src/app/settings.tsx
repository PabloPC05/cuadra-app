// App settings: the server that holds my groups, push notifications, appearance and what
// this app is. Everyone in a group has to point at the same server, otherwise they don't
// see each other, so changing it refreshes every group.

import Constants from 'expo-constants';
import { Stack, router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Switch, View } from 'react-native';

import { AppText, HeaderButton, Icon, Row, ScrollScreen, Section, TextField } from '@/components/ui';
import { ApiError, createApi } from '@/lib/api';
import { defaultServerUrl, stripSlash } from '@/lib/config';
import { haptics } from '@/lib/haptics';
import { useStore } from '@/lib/store';
import { MIN_TOUCH, SCREEN_MARGIN, spacing, useTheme } from '@/theme';

type Probe = { status: 'idle' } | { status: 'testing' } | { status: 'ok' } | { status: 'failed'; message: string };

const URL_PATTERN = /^https?:\/\/\S+$/i;
const PUSH_FALLBACK =
  'Este build no puede recibir avisos. Necesitan una compilación propia (EAS) con los permisos de notificaciones.';

/**
 * The notifications controller explains why it could not turn on (for example, that the app
 * has to be built with EAS). Read it defensively: the controller is optional API.
 */
function notificationReason(controller: unknown): string | null {
  const maybe = controller as { reason?: (() => string | null) | string | null; lastError?: string | null };
  try {
    if (typeof maybe.reason === 'function') return maybe.reason() ?? null;
    if (typeof maybe.reason === 'string') return maybe.reason;
    if (typeof maybe.lastError === 'string') return maybe.lastError;
  } catch {
    return null;
  }
  return null;
}

/** A settings row with a switch; the whole row is the control, like iOS Settings. */
function SwitchRow({
  title,
  subtitle,
  value,
  disabled,
  onToggle,
}: {
  title: string;
  subtitle?: string;
  value: boolean;
  disabled?: boolean;
  onToggle: (value: boolean) => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={() => onToggle(!value)}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityLabel={title}
      accessibilityHint={subtitle}
      accessibilityState={{ checked: value, disabled: !!disabled }}
      android_ripple={{ color: colors.fill }}
      style={({ pressed }) => [
        styles.switchRow,
        { opacity: disabled ? 0.5 : 1, backgroundColor: pressed ? colors.fill : 'transparent' },
      ]}
    >
      <View style={styles.switchText}>
        <AppText>{title}</AppText>
        {subtitle ? (
          <AppText variant="subheadline" color="secondary">
            {subtitle}
          </AppText>
        ) : null}
      </View>
      <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Switch
          value={value}
          onValueChange={onToggle}
          disabled={disabled}
          trackColor={{ true: colors.tint, false: colors.fill }}
          ios_backgroundColor={colors.fill}
          accessible={false}
        />
      </View>
    </Pressable>
  );
}

export default function SettingsScreen() {
  const { colors } = useTheme();
  const { serverUrl, setServerUrl, refreshAll, notifications } = useStore();
  const [draft, setDraft] = useState(serverUrl);
  const [probe, setProbe] = useState<Probe>({ status: 'idle' });
  const [saving, setSaving] = useState(false);

  const [pushOn, setPushOn] = useState(() => notifications.enabled());
  const [pushBusy, setPushBusy] = useState(false);
  const [pushReason, setPushReason] = useState<string | null>(null);

  const version = useMemo(() => Constants.expoConfig?.version ?? '1.0.0', []);

  // Groups live on the server: after pointing at another one, fetch them again.
  const initialUrl = useRef(serverUrl);
  useEffect(() => {
    if (serverUrl === initialUrl.current) return;
    void refreshAll();
  }, [refreshAll, serverUrl]);

  useEffect(() => {
    setPushOn(notifications.enabled());
    return notifications.subscribe(() => setPushOn(notifications.enabled()));
  }, [notifications]);

  const togglePush = useCallback(
    async (next: boolean) => {
      if (pushBusy) return;
      haptics.selection();
      setPushBusy(true);
      setPushReason(null);
      try {
        const enabled = await notifications.setEnabled(next);
        setPushOn(enabled);
        if (next && !enabled) {
          haptics.error();
          setPushReason(notificationReason(notifications) ?? PUSH_FALLBACK);
        } else if (next) {
          haptics.success();
        }
      } catch {
        haptics.error();
        setPushOn(notifications.enabled());
        setPushReason('No se han podido cambiar los avisos. Inténtalo de nuevo.');
      } finally {
        setPushBusy(false);
      }
    },
    [notifications, pushBusy],
  );

  const test = useCallback(async () => {
    const clean = stripSlash(draft);
    if (!URL_PATTERN.test(clean)) {
      haptics.error();
      setProbe({ status: 'failed', message: 'Escribe una dirección que empiece por http:// o https://' });
      return;
    }
    setProbe({ status: 'testing' });
    try {
      await createApi(clean).health();
      haptics.success();
      setProbe({ status: 'ok' });
    } catch (error) {
      haptics.error();
      const failure = error instanceof ApiError ? error : new ApiError(String(error), 0);
      setProbe({ status: 'failed', message: failure.message });
    }
  }, [draft]);

  const save = useCallback(async () => {
    const clean = stripSlash(draft);
    if (!URL_PATTERN.test(clean)) {
      haptics.error();
      setProbe({ status: 'failed', message: 'Escribe una dirección que empiece por http:// o https://' });
      return;
    }
    setSaving(true);
    try {
      await setServerUrl(clean);
      setDraft(clean);
      setProbe({ status: 'idle' });
      haptics.success();
    } finally {
      setSaving(false);
    }
  }, [draft, setServerUrl]);

  const reset = useCallback(async () => {
    haptics.selection();
    await setServerUrl(null);
    setDraft(defaultServerUrl());
    setProbe({ status: 'idle' });
  }, [setServerUrl]);

  return (
    <>
      <Stack.Screen options={{ headerRight: () => <HeaderButton title="OK" bold onPress={() => router.back()} /> }} />
      <ScrollScreen>
        <Section
          header="Servidor"
          separatorInset={16}
          footer="Todos los miembros de un grupo tienen que usar el mismo servidor para ver los mismos gastos."
        >
          <TextField
            value={draft}
            onChangeText={(value) => {
              setDraft(value);
              if (probe.status !== 'idle') setProbe({ status: 'idle' });
            }}
            placeholder={defaultServerUrl()}
            accessibilityLabel="Dirección del servidor"
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
          />
          <Row
            title="Probar conexión"
            action
            onPress={() => void test()}
            accessibilityLabel="Probar conexión"
            accessibilityHint="Comprueba si el servidor responde"
            value={
              probe.status === 'testing' ? (
                <ActivityIndicator color={colors.tint} />
              ) : probe.status === 'ok' ? (
                <Icon ios="checkmark.circle.fill" android="check_circle" size={20} color={colors.positive} />
              ) : probe.status === 'failed' ? (
                <Icon ios="xmark.circle.fill" android="cancel" size={20} color={colors.negative} />
              ) : null
            }
          />
          <Row
            title="Guardar"
            action
            onPress={() => void save()}
            accessibilityLabel="Guardar servidor"
            accessibilityHint="Guarda la dirección y vuelve a cargar tus grupos"
            value={saving ? <ActivityIndicator color={colors.tint} /> : null}
          />
          <Row title="Restablecer" destructive onPress={() => void reset()} accessibilityHint="Vuelve a la dirección predeterminada" />
        </Section>

        {probe.status === 'failed' ? (
          <AppText
            variant="footnote"
            color="negative"
            accessibilityRole="text"
            style={{ marginHorizontal: SCREEN_MARGIN + spacing.lg, marginTop: spacing.sm }}
          >
            {probe.message}
          </AppText>
        ) : probe.status === 'ok' ? (
          <AppText
            variant="footnote"
            color="positive"
            accessibilityRole="text"
            style={{ marginHorizontal: SCREEN_MARGIN + spacing.lg, marginTop: spacing.sm }}
          >
            Conexión correcta.
          </AppText>
        ) : null}

        <Section
          header="Notificaciones"
          separatorInset={16}
          footer="Avisos de los gastos nuevos o editados en tus grupos, de los movimientos periódicos y de los recordatorios de pago."
        >
          <SwitchRow
            title="Avisos"
            subtitle={pushOn ? 'Activados en este dispositivo' : 'Desactivados'}
            value={pushOn}
            disabled={pushBusy}
            onToggle={(next) => void togglePush(next)}
          />
        </Section>

        {pushReason ? (
          <View accessibilityRole="alert" style={{ marginHorizontal: SCREEN_MARGIN + spacing.lg, marginTop: spacing.sm }}>
            <AppText variant="footnote" color="negative">
              {pushReason}
            </AppText>
          </View>
        ) : null}

        <Section header="Apariencia" separatorInset={16} footer="Cuadra sigue el modo claro u oscuro del sistema, también al cambiar de hora o de brillo.">
          <Row title="Tema" value="Automático" accessibilityLabel="Tema: automático, sigue el sistema" />
        </Section>

        <Section header="Acerca de" separatorInset={16}>
          <Row title="Versión" value={version} accessibilityLabel={`Versión ${version}`} />
          <View style={styles.text}>
            <AppText color="secondary">
              Cuadra reparte gastos entre amigos sin cuentas: el enlace del grupo es la llave.
            </AppText>
          </View>
          <View style={styles.text}>
            <AppText color="secondary">Datos y privacidad: tus grupos se guardan en tu servidor.</AppText>
          </View>
        </Section>
      </ScrollScreen>
    </>
  );
}

const styles = StyleSheet.create({
  switchRow: {
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.lg,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  switchText: { flex: 1, gap: 2 },
  text: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
});
