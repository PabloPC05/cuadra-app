// «Compartir y permisos»: one link per permission level, each with its QR, its code and an
// explanation of what it allows. Nobody needs an account: the link is the permission.
// The read link can be rotated, which invalidates the old one for everybody.

import { Stack, router, useLocalSearchParams } from 'expo-router';
import type { ComponentType } from 'react';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, View, type NativeSyntheticEvent } from 'react-native';
import SegmentedControl, { type SegmentedControlProps } from '@react-native-segmented-control/segmented-control';

import { ShareLinkCard } from '@/components/sharing';
import { AppText, Banner, Button, EmptyState, Icon, Row, ScrollScreen, Section } from '@/components/ui';
import { describe } from '@/components/group-settings';
import { haptics } from '@/lib/haptics';
import { useGroup } from '@/lib/store';
import { spacing } from '@/theme';

// The package types its control as a pre-React-19 class component; the runtime is fine.
const Segments = SegmentedControl as unknown as ComponentType<SegmentedControlProps>;

type Level = 'edit' | 'read' | 'owner';

const LEVELS: { key: Level; label: string; footer: string }[] = [
  {
    key: 'edit',
    label: 'Editar',
    footer: 'Pueden añadir y editar movimientos.',
  },
  {
    key: 'read',
    label: 'Solo ver',
    footer: 'Solo pueden ver saldos y movimientos.',
  },
  {
    key: 'owner',
    label: 'Administrar',
    footer:
      'Pueden además borrar el grupo, cambiar ajustes y estos enlaces: compártelo solo con quien vaya a administrar.',
  },
];

export default function SharingScreen() {
  const { gid: rawGid } = useLocalSearchParams<{ gid?: string }>();
  const gid = typeof rawGid === 'string' ? rawGid : '';
  const { group, access, loading, notFound, offline, error, refresh, updateGroup } = useGroup(gid);

  const [level, setLevel] = useState<Level>('edit');
  const [rotating, setRotating] = useState(false);

  // Edit token: the explicit one (owner level) or the id when this device has edit access.
  const editToken = group?.editToken ?? (access === 'edit' ? group?.id : undefined);
  const readToken = group?.readToken ?? (access === 'read' ? group?.id : undefined);
  const ownerToken = group?.ownerToken;

  const available = useMemo(() => {
    const levels: Level[] = [];
    if (editToken) levels.push('edit');
    if (readToken) levels.push('read');
    if (ownerToken) levels.push('owner');
    return levels;
  }, [editToken, ownerToken, readToken]);

  const shown = available.includes(level) ? level : available[0] ?? 'read';
  const info = LEVELS.find((entry) => entry.key === shown) ?? LEVELS[1];
  const token = shown === 'edit' ? editToken : shown === 'owner' ? ownerToken : readToken;

  const onSegment = useCallback((event: NativeSyntheticEvent<{ selectedSegmentIndex: number }>) => {
    const next = available[event.nativeEvent.selectedSegmentIndex];
    if (next) {
      haptics.selection();
      setLevel(next);
    }
  }, [available]);

  const rotate = useCallback(() => {
    Alert.alert(
      'Cambiar el enlace de solo lectura',
      'El enlace actual dejará de funcionar: quien lo tenga no podrá volver a abrir el grupo hasta que le mandes el nuevo.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Cambiar',
          style: 'destructive',
          onPress: async () => {
            setRotating(true);
            try {
              await updateGroup({ rotateReadToken: true });
              haptics.success();
            } catch (e) {
              haptics.error();
              Alert.alert('No se pudo cambiar el enlace', describe(e, 'Vuelve a intentarlo.'));
            } finally {
              setRotating(false);
            }
          },
        },
      ],
    );
  }, [updateGroup]);

  return (
    <>
      <Stack.Screen options={{ title: 'Compartir y permisos' }} />
      <ScrollScreen>
        {group ? (
          <>
            {access === 'read' ? (
              <Banner
                tone="info"
                icon={{ ios: 'eye', android: 'visibility' }}
                text="Estás viendo el grupo con un enlace de solo lectura: no puedes crear otros enlaces."
              />
            ) : null}
            {offline ? (
              <Banner tone="warning" icon={{ ios: 'wifi.slash', android: 'wifi_off' }} text="Sin conexión: los cambios están desactivados." />
            ) : null}

            {available.length > 1 ? (
              <View style={{ paddingHorizontal: spacing.lg, marginTop: spacing.lg }}>
                <Segments
                  values={LEVELS.filter((entry) => available.includes(entry.key)).map((entry) => entry.label)}
                  selectedIndex={Math.max(0, available.indexOf(shown))}
                  onChange={onSegment}
                  accessibilityLabel="Nivel de permiso del enlace"
                />
              </View>
            ) : null}

            {token ? (
              <ShareLinkCard groupName={group.name} token={token} footer={info.footer} />
            ) : (
              <Banner tone="warning" icon={{ ios: 'link.badge.plus', android: 'link_off' }} text="Este enlace todavía no está disponible." />
            )}

            {shown === 'read' && access !== 'read' ? (
              <Section
                header="Enlace de solo lectura"
                footer="Perfecto para quien solo quiere consultar. Si se filtra, cámbialo y el anterior deja de funcionar."
              >
                <Row
                  title={rotating ? 'Cambiando…' : 'Cambiar el enlace de solo lectura'}
                  action
                  leading={<Icon ios="arrow.triangle.2.circlepath" android="sync" size={20} />}
                  value={rotating ? <ActivityIndicator size="small" /> : undefined}
                  onPress={rotate}
                  disabled={rotating}
                  accessibilityLabel="Cambiar el enlace de solo lectura"
                  accessibilityHint="Genera un enlace nuevo: el anterior deja de funcionar"
                />
              </Section>
            ) : null}

            {shown === 'owner' ? (
              <Section
                header="Enlace de administración"
                footer="Guárdalo en un lugar seguro: quien lo tenga puede borrar el grupo para todos."
              >
                <Banner
                  tone="warning"
                  icon={{ ios: 'exclamationmark.shield', android: 'shield' }}
                  text="Este es el enlace más poderoso del grupo. No lo publiques."
                />
              </Section>
            ) : null}
          </>
        ) : notFound ? (
          <EmptyState
            emoji="🔗"
            title="Este grupo ya no existe"
            message="Revisa el enlace o pide uno nuevo a quien te lo mandó."
            action={<Button title="Volver" variant="tinted" onPress={() => router.replace('/')} />}
          />
        ) : loading || !error ? (
          <View style={{ alignItems: 'center', gap: spacing.md, paddingTop: spacing.xxl * 2 }}>
            <ActivityIndicator />
            <AppText color="secondary">Cargando enlaces…</AppText>
          </View>
        ) : (
          <View style={{ gap: spacing.md, paddingTop: spacing.lg }}>
            <Banner
              tone="warning"
              icon={{ ios: 'wifi.slash', android: 'wifi_off' }}
              text={offline ? 'Sin conexión con el servidor. Vuelve a intentarlo cuando tengas red.' : error}
            />
            <Button title="Reintentar" variant="tinted" onPress={() => void refresh()} style={{ marginHorizontal: spacing.lg }} />
          </View>
        )}
      </ScrollScreen>
    </>
  );
}

