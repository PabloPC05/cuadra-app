// «Miembro»: one person of the group. Photo, name, "cuenta como" (default share), whether
// they take part in new movements, if it is me, and the payment details shown when someone
// settles a debt with them. Everything saves on blur with a haptic confirmation.

import * as ImagePicker from 'expo-image-picker';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, TextInput, View } from 'react-native';

import { presentActions } from '@/components/ui/ActionSheet';
import {
  MemberAvatar,
  StepperRow,
  SwitchRow,
  describe,
} from '@/components/group-settings';
import { AppText, Banner, Button, Icon, Row, ScrollScreen, Section, TextField } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { parsePaymentInfo, type PaymentMethod } from '@/lib/domain';
import { useGroup } from '@/lib/store';
import { radius, spacing, typography, useTheme } from '@/theme';

const NAME_MAX = 60;
const PAYMENT_MAX = 200;
const WEIGHT_MIN = 0.01;
const WEIGHT_MAX = 100;

/** Icon for each kind of payment detail, in both symbol sets. */
const METHOD_ICON: Record<PaymentMethod['kind'], { ios: Parameters<typeof Icon>[0]['ios']; android: Parameters<typeof Icon>[0]['android'] }> = {
  iban: { ios: 'building.columns', android: 'account_balance' },
  paypal: { ios: 'p.circle', android: 'payments' },
  bizum: { ios: 'phone', android: 'smartphone' },
  lightning: { ios: 'bolt', android: 'bolt' },
  revolut: { ios: 'r.circle', android: 'credit_card' },
  url: { ios: 'link', android: 'link' },
  text: { ios: 'text.alignleft', android: 'notes' },
};

const METHOD_NAME: Record<PaymentMethod['kind'], string> = {
  iban: 'IBAN',
  paypal: 'PayPal',
  bizum: 'Bizum',
  lightning: 'Lightning',
  revolut: 'Revolut',
  url: 'Enlace',
  text: 'Texto',
};

/** Looks like the start of an IBAN (two letters + two check digits). */
function looksLikeIban(text: string): boolean {
  return /^[A-Za-z]{2}\s?\d{2}/.test(text.trim());
}

export default function MemberScreen() {
  const { colors } = useTheme();
  const { gid: rawGid, mid: rawMid } = useLocalSearchParams<{ gid?: string; mid?: string }>();
  const gid = typeof rawGid === 'string' ? rawGid : '';
  const mid = typeof rawMid === 'string' ? rawMid : '';
  const {
    group,
    meId,
    canEditOnline: canEdit,
    archived,
    readOnly,
    offline,
    loading,
    notFound,
    error,
    refresh,
    updateMember,
    deleteMember,
    setMe,
    uploadAttachment,
  } = useGroup(gid);

  const member = group?.members.find((item) => item.id === mid) ?? null;

  const [name, setName] = useState('');
  const [payment, setPayment] = useState('');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [busy, setBusy] = useState(false);

  // Follow the server values, but never while the user is typing (the live refresh only
  // re-runs these when the stored value really changed).
  const storedName = member?.name ?? '';
  const storedPayment = member?.paymentInfo ?? '';
  useEffect(() => {
    setName(storedName);
  }, [storedName]);
  useEffect(() => {
    setPayment(storedPayment);
  }, [storedPayment]);

  const editable = canEdit && !!member;

  const showError = useCallback((e: unknown, title: string) => {
    haptics.error();
    Alert.alert(title, describe(e, 'Vuelve a intentarlo.'));
  }, []);

  const save = useCallback(
    async (patch: Parameters<typeof updateMember>[1], title: string) => {
      if (!member || !canEdit) return;
      try {
        await updateMember(member.id, patch);
        haptics.success();
      } catch (e) {
        showError(e, title);
      }
    },
    [canEdit, member, showError, updateMember],
  );

  const commitName = useCallback(async () => {
    if (!member) return;
    const next = name.trim();
    if (next === member.name) {
      setName(member.name);
      return;
    }
    if (next.length === 0) {
      haptics.error();
      setName(member.name);
      Alert.alert('Falta el nombre', 'El nombre no puede estar vacío.');
      return;
    }
    if (next.length > NAME_MAX) {
      haptics.error();
      setName(member.name);
      Alert.alert('Nombre demasiado largo', `Usa como máximo ${NAME_MAX} caracteres.`);
      return;
    }
    await save({ name: next }, 'No se pudo cambiar el nombre');
  }, [member, name, save]);

  const commitPayment = useCallback(async () => {
    if (!member) return;
    const next = payment.trim();
    if (next === member.paymentInfo) return;
    if (next.length > PAYMENT_MAX) {
      haptics.error();
      Alert.alert('Demasiado largo', `Los datos de pago no pueden superar ${PAYMENT_MAX} caracteres.`);
      return;
    }
    await save({ paymentInfo: next }, 'No se pudieron guardar los datos de pago');
  }, [member, payment, save]);

  const methods = useMemo(() => parsePaymentInfo(payment), [payment]);
  const lines = useMemo(
    () => payment.split(/[\n;]+/).map((line) => line.trim()).filter((line) => line.length > 0),
    [payment],
  );
  const badIbans = lines.filter((line, index) => looksLikeIban(line) && methods[index]?.kind !== 'iban');

  const pickPhoto = useCallback(
    async (source: 'camera' | 'library') => {
      if (!member || !canEdit) return;
      try {
        const permission =
          source === 'camera'
            ? await ImagePicker.requestCameraPermissionsAsync()
            : await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!permission.granted) {
          haptics.warning();
          Alert.alert(
            'Hace falta permiso',
            source === 'camera'
              ? 'Cuadra necesita la cámara para hacer la foto. Puedes activarla en Ajustes.'
              : 'Cuadra necesita acceso a tus fotos para elegirla. Puedes activarlo en Ajustes.',
          );
          return;
        }
        const options: ImagePicker.ImagePickerOptions = {
          mediaTypes: ['images'],
          allowsEditing: true,
          aspect: [1, 1],
          quality: 0.8,
        };
        const result =
          source === 'camera'
            ? await ImagePicker.launchCameraAsync(options)
            : await ImagePicker.launchImageLibraryAsync(options);
        const asset = result.canceled ? undefined : result.assets[0];
        if (!asset) return;
        setPhotoBusy(true);
        const attachment = await uploadAttachment(asset.uri, asset.mimeType ?? 'image/jpeg');
        await updateMember(member.id, { photo: attachment.id });
        haptics.success();
      } catch (e) {
        showError(e, 'No se pudo cambiar la foto');
      } finally {
        setPhotoBusy(false);
      }
    },
    [canEdit, member, showError, updateMember, uploadAttachment],
  );

  const removePhoto = useCallback(async () => {
    if (!member) return;
    setPhotoBusy(true);
    try {
      await updateMember(member.id, { photo: null });
      haptics.success();
    } catch (e) {
      showError(e, 'No se pudo quitar la foto');
    } finally {
      setPhotoBusy(false);
    }
  }, [member, showError, updateMember]);

  const openPhotoMenu = useCallback(() => {
    if (!member || !canEdit) return;
    presentActions({
      title: `Foto de ${member.name}`,
      actions: [
        { label: 'Hacer foto', onPress: () => void pickPhoto('camera') },
        { label: 'Elegir de la galería', onPress: () => void pickPhoto('library') },
        ...(member.photo
          ? [{ label: 'Quitar foto', destructive: true, onPress: () => void removePhoto() }]
          : []),
      ],
    });
  }, [canEdit, member, pickPhoto, removePhoto]);

  const changeWeight = useCallback(
    (weight: number) => {
      if (!member || weight === member.weight) return;
      void save({ weight }, 'No se pudo cambiar la cuenta');
    },
    [member, save],
  );

  const toggleInclude = useCallback(
    (include: boolean) => {
      void save({ archived: !include }, include ? 'No se pudo incluir' : 'No se pudo archivar');
    },
    [save],
  );

  const chooseMe = useCallback(() => {
    if (!member) return;
    setMe(member.id);
    haptics.success();
  }, [member, setMe]);

  const askDelete = useCallback(() => {
    if (!member || !canEdit) return;
    Alert.alert(
      `¿Eliminar a ${member.name}?`,
      'Saldrá del grupo. Si aparece en algún movimiento no se puede eliminar: mejor no incluirlo en los nuevos.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Eliminar',
          style: 'destructive',
          onPress: async () => {
            setBusy(true);
            try {
              await deleteMember(member.id);
              if (meId === member.id) setMe('');
              haptics.success();
              if (router.canGoBack()) router.back();
              else router.replace(`/g/${gid}/settings`);
            } catch (e) {
              if (e instanceof ApiError && e.status === 409) {
                haptics.warning();
                Alert.alert(
                  'No se puede eliminar',
                  `${member.name} aparece en movimientos del grupo, así que se quedaría sin persona. Puedes dejar de incluirla en los movimientos nuevos.`,
                  [
                    { text: 'Cancelar', style: 'cancel' },
                    {
                      text: 'No incluir en nuevos movimientos',
                      onPress: () => void save({ archived: true }, 'No se pudo archivar'),
                    },
                  ],
                );
                return;
              }
              showError(e, 'No se pudo eliminar');
            } finally {
              setBusy(false);
            }
          },
        },
      ],
    );
  }, [canEdit, deleteMember, gid, meId, member, save, setMe, showError]);

  return (
    <>
      <Stack.Screen options={{ title: member?.name ?? 'Miembro' }} />
      <ScrollScreen>
        {member ? (
          <>
            {readOnly ? (
              <Banner
                tone="info"
                icon={{ ios: 'eye', android: 'visibility' }}
                text="Solo lectura: puedes ver la ficha, pero no cambiarla."
              />
            ) : archived ? (
              <Banner
                tone="warning"
                icon={{ ios: 'archivebox', android: 'archive' }}
                text="El grupo está archivado: restáuralo en los ajustes del grupo para cambiar algo."
              />
            ) : offline ? (
              <Banner
                tone="warning"
                icon={{ ios: 'wifi.slash', android: 'wifi_off' }}
                text="Sin conexión: los cambios están desactivados."
              />
            ) : null}

            <View style={styles.hero}>
              <MemberAvatar member={member} size={96} gid={gid} />
              <Button
                title={photoBusy ? 'Subiendo…' : 'Cambiar foto'}
                variant="tinted"
                size="small"
                onPress={openPhotoMenu}
                disabled={!editable || photoBusy}
                loading={photoBusy}
                accessibilityHint="Hacer una foto, elegirla de la galería o quitarla"
              />
            </View>

            <Section header="Nombre">
              <TextField
                value={name}
                onChangeText={setName}
                onBlur={() => void commitName()}
                onSubmitEditing={() => void commitName()}
                placeholder="Nombre"
                maxLength={NAME_MAX}
                returnKeyType="done"
                autoCorrect={false}
                editable={editable}
                accessibilityLabel="Nombre de la persona"
              />
            </Section>

            <Section
              header="Reparto"
              footer="Útil para parejas o familias: cuenta como 2 en los gastos nuevos."
            >
              <StepperRow
                title="Cuenta como"
                value={member.weight}
                onChange={changeWeight}
                min={WEIGHT_MIN}
                max={WEIGHT_MAX}
                disabled={!editable}
                accessibilityLabel={`Cuenta como ${member.name}`}
              />
              <SwitchRow
                title="Incluir en nuevos movimientos"
                subtitle={member.archived ? 'Ahora mismo no aparece al crear movimientos.' : undefined}
                value={!member.archived}
                onValueChange={toggleInclude}
                disabled={!editable}
                accessibilityLabel={`Incluir a ${member.name} en nuevos movimientos`}
              />
              <Row
                title="Esta persona soy yo"
                subtitle={meId === member.id ? 'Cuadra te enseña su parte de cada movimiento.' : undefined}
                checked={meId === member.id}
                onPress={chooseMe}
                accessibilityLabel={`Esta persona soy yo: ${member.name}`}
              />
            </Section>

            <Section
              header="Datos de pago"
              footer="Una por línea: IBAN, Bizum, PayPal.me, Revolut o Lightning. Se enseñan a quien vaya a saldar una deuda contigo."
            >
              <View style={styles.paymentField}>
                <TextInput
                  value={payment}
                  onChangeText={setPayment}
                  onBlur={() => void commitPayment()}
                  editable={editable}
                  multiline
                  maxLength={PAYMENT_MAX}
                  placeholder={'ES91 2100 0418 4502 0005 1332\n600 123 456\npaypal.me/ana'}
                  placeholderTextColor={colors.tertiaryLabel}
                  selectionColor={colors.tint}
                  accessibilityLabel={`Datos de pago de ${member.name}`}
                  style={[typography.body, styles.paymentInput, { color: colors.label, backgroundColor: colors.fill }]}
                />
              </View>
              {methods.length > 0 ? (
                methods.map((method, index) => (
                  <Row
                    key={`${method.kind}-${index}`}
                    title={method.label}
                    subtitle={METHOD_NAME[method.kind]}
                    leading={<Icon {...METHOD_ICON[method.kind]} size={20} />}
                    accessibilityLabel={`${METHOD_NAME[method.kind]}: ${method.label}`}
                  />
                ))
              ) : (
                <Row title="Sin datos de pago" subtitle="Solo verán el nombre." accessibilityLabel="Sin datos de pago" />
              )}
              {badIbans.length > 0 ? (
                <Row
                  title="IBAN no válido"
                  subtitle={badIbans.join(', ')}
                  leading={<Icon ios="exclamationmark.triangle" android="warning" size={20} color={colors.warning} />}
                  accessibilityLabel="Hay un IBAN que no parece válido"
                />
              ) : null}
            </Section>

            <Section footer="Si aparece en movimientos no se puede eliminar: deja de incluirla en los nuevos.">
              <Row
                title="Eliminar persona"
                destructive
                leading={<Icon ios="trash" android="delete" size={20} color={colors.negative} />}
                value={busy ? <ActivityIndicator size="small" /> : undefined}
                onPress={askDelete}
                disabled={!editable || busy}
                accessibilityLabel={`Eliminar a ${member.name}`}
                accessibilityHint="La quita del grupo si no aparece en movimientos"
              />
            </Section>
          </>
        ) : notFound ? (
          <View style={{ gap: spacing.md }}>
            <AppText align="center" color="secondary">
              Esta persona ya no está en el grupo.
            </AppText>
            <Button
              title="Volver a los ajustes"
              variant="tinted"
              onPress={() => router.replace(`/g/${gid}/settings`)}
              style={{ marginHorizontal: spacing.lg }}
            />
          </View>
        ) : loading || !error ? (
          <View style={{ alignItems: 'center', gap: spacing.md, paddingTop: spacing.xxl * 2 }}>
            <ActivityIndicator />
            <AppText color="secondary">Cargando la ficha…</AppText>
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

const styles = StyleSheet.create({
  hero: { alignItems: 'center', gap: spacing.md, paddingTop: spacing.xl },
  paymentField: { padding: spacing.md },
  paymentInput: {
    minHeight: 88,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingTop: 10,
    paddingBottom: 10,
    textAlignVertical: 'top',
  },
});
