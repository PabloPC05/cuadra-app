// Create a group: name, icon, colour, currency and the people in it.
// The first person is always you, which is what saves the "¿quién eres?" question later.
// Each person can "count as" more than one (a couple, a family) when expenses are split.
// The API creates the group with the names only, so the colour and those default shares go
// in a second step right after creation.

import { Stack, router } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, View } from 'react-native';

import { ColorSwatches } from '@/components/home/ColorSwatches';
import { EmojiGrid } from '@/components/home/EmojiGrid';
import { MemberRow } from '@/components/home/MemberRow';
import { AppText, HeaderButton, Icon, Row, ScrollScreen, Section, TextField } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { CURRENCIES, currencyInfo, type CurrencyCode } from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { useStore } from '@/lib/store';
import { SCREEN_MARGIN, spacing, useTheme } from '@/theme';

interface DraftMember {
  name: string;
  /** Default share ("cuenta como"); 1 = one person. */
  weight: number;
}

function duplicates(names: string[]): boolean {
  const seen = new Set(names.map((name) => name.toLocaleLowerCase('es')));
  return seen.size !== names.length;
}

export default function NewGroupScreen() {
  const { colors } = useTheme();
  const { createGroup, mutate } = useStore();

  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState<string>('🌴');
  const [color, setColor] = useState<string | null>(null);
  const [currency, setCurrency] = useState<CurrencyCode>('EUR');
  const [members, setMembers] = useState<DraftMember[]>([{ name: '', weight: 1 }]);
  const [currencyOpen, setCurrencyOpen] = useState(false);
  const [creating, setCreating] = useState(false);

  /** The people that will be created, in order: only rows with a name. */
  const entries = useMemo(
    () => members.filter((member) => member.name.trim().length > 0),
    [members],
  );
  const names = useMemo(() => entries.map((member) => member.name.trim()), [entries]);
  const repeated = useMemo(() => duplicates(names), [names]);
  const valid = name.trim().length > 0 && names.length > 0 && !repeated;

  const changeName = useCallback((index: number, value: string) => {
    setMembers((current) => current.map((member, position) => (position === index ? { ...member, name: value } : member)));
  }, []);

  const changeWeight = useCallback((index: number, weight: number) => {
    haptics.selection();
    setMembers((current) => current.map((member, position) => (position === index ? { ...member, weight } : member)));
  }, []);

  const addPerson = useCallback(() => {
    haptics.selection();
    setMembers((current) => [...current, { name: '', weight: 1 }]);
  }, []);

  const removePerson = useCallback((index: number) => {
    haptics.selection();
    setMembers((current) => current.filter((_, position) => position !== index));
  }, []);

  const submit = useCallback(async () => {
    if (creating) return;
    if (!valid) {
      haptics.error();
      return;
    }
    setCreating(true);
    try {
      const snapshot = await createGroup({ name: name.trim(), emoji, currency, members: names, ...(color ? { color } : {}) });
      const gid = snapshot.group.id;
      // The group already exists: colour and "cuenta como" are best-effort and can be fixed
      // later in the group settings.
      try {
        for (let index = 0; index < entries.length; index += 1) {
          const weight = entries[index]?.weight ?? 1;
          if (weight === 1) continue;
          const memberId = snapshot.group.members[index]?.id;
          if (!memberId) continue;
          await mutate(gid, (api) => api.updateMember(gid, memberId, { weight }));
        }
      } catch {
        // Ignored on purpose: the group is created and the values can be edited afterwards.
      }
      haptics.success();
      router.replace(`/g/${gid}`);
    } catch (error) {
      haptics.error();
      const failure = error instanceof ApiError ? error : new ApiError(String(error), 0);
      Alert.alert(failure.message, failure.details.length > 0 ? failure.details.join('\n') : undefined);
    } finally {
      setCreating(false);
    }
  }, [color, createGroup, creating, currency, emoji, entries, mutate, name, names, valid]);

  const info = currencyInfo(currency);

  return (
    <>
      <Stack.Screen
        options={{
          headerLeft: () => (
            <HeaderButton title="Cancelar" onPress={() => router.back()} disabled={creating} />
          ),
          headerRight: () =>
            creating ? (
              <View style={{ paddingHorizontal: spacing.sm, minHeight: 44, justifyContent: 'center' }}>
                <ActivityIndicator color={colors.tint} />
              </View>
            ) : (
              <HeaderButton title="Crear" bold onPress={() => void submit()} disabled={!valid} />
            ),
        }}
      />
      <ScrollScreen>
        <Section header="Nombre">
          <TextField
            value={name}
            onChangeText={setName}
            placeholder="Viaje a Cádiz"
            accessibilityLabel="Nombre del grupo"
            autoFocus
            autoCapitalize="sentences"
            maxLength={60}
            returnKeyType="done"
            onSubmitEditing={() => void submit()}
          />
        </Section>

        <Section header="Icono">
          <EmojiGrid value={emoji} onChange={setEmoji} />
        </Section>

        <Section header="Color" footer="El color de la ficha del grupo en la lista. Es opcional.">
          <ColorSwatches value={color} onChange={setColor} />
        </Section>

        <Section
          header="Moneda"
          footer="Los saldos se calculan siempre en esta moneda. Podrás cambiarla mientras no haya movimientos."
          separatorInset={16}
        >
          <Row
            title={`${currency} · ${info.name}`}
            chevron={!currencyOpen}
            onPress={() => {
              haptics.selection();
              setCurrencyOpen((open) => !open);
            }}
            accessibilityLabel={`Moneda: ${currency}, ${info.name}`}
            accessibilityHint={currencyOpen ? 'Oculta la lista de monedas' : 'Muestra la lista de monedas'}
          />
          {currencyOpen
            ? CURRENCIES.map((option) => (
                <Row
                  key={option.code}
                  title={`${option.code} · ${option.name}`}
                  checked={option.code === currency}
                  onPress={() => {
                    haptics.selection();
                    setCurrency(option.code);
                    setCurrencyOpen(false);
                  }}
                  accessibilityLabel={`${option.code}, ${option.name}`}
                />
              ))
            : null}
        </Section>

        <Section
          header="Miembros"
          footer="Tú serás el primer miembro. «Cuenta como» reparte los gastos con más peso: 2 para una pareja o para alguien que paga el doble."
          separatorInset={16}
        >
          <MemberRow
            value={members[0]?.name ?? ''}
            onChangeText={(text) => changeName(0, text)}
            placeholder="Tu nombre"
            accessibilityLabel="Tu nombre"
            weight={members[0]?.weight ?? 1}
            onWeightChange={(weight) => changeWeight(0, weight)}
            returnKeyType="next"
            onSubmitEditing={addPerson}
          />
          {members.slice(1).map((member, index) => (
            <MemberRow
              key={index + 1}
              value={member.name}
              onChangeText={(text) => changeName(index + 1, text)}
              placeholder="Nombre"
              accessibilityLabel={`Miembro ${index + 2}`}
              weight={member.weight}
              onWeightChange={(weight) => changeWeight(index + 1, weight)}
              onRemove={() => removePerson(index + 1)}
            />
          ))}
          <Row
            title="Añadir persona"
            action
            leading={<Icon ios="plus.circle" android="add_circle" size={20} />}
            onPress={addPerson}
            accessibilityLabel="Añadir persona"
            accessibilityHint="Añade otra fila para una persona"
          />
        </Section>

        {repeated ? (
          <AppText variant="footnote" color="negative" style={{ marginHorizontal: SCREEN_MARGIN + spacing.lg, marginTop: spacing.sm }}>
            Hay dos personas con el mismo nombre.
          </AppText>
        ) : null}
      </ScrollScreen>
    </>
  );
}
