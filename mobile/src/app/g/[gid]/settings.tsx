// «Ajustes del grupo»: identity (name, icon, colour, currency), people, who I am, the two
// group switches, the ways into categories / rates / permissions, exports, manual balance
// import, "start a similar group", archiving and the destructive zone. Inset grouped rows,
// dark mode through the theme tokens, every control disabled with an explanation when the
// link is read-only, the group is archived or there is no connection.

import * as Clipboard from 'expo-clipboard';
import { File, Paths } from 'expo-file-system';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { useCallback, useEffect, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Alert, Linking, Platform, Share, StyleSheet, View } from 'react-native';

import {
  ChoiceSheet,
  ColorSheet,
  EmojiSheet,
  GROUP_COLORS,
  ImportBalancesSheet,
  MemberAvatar,
  PromptSheet,
  SimilarGroupSheet,
  SwitchRow,
  describe,
  exportFileName,
  transferInput,
  type ChoiceOption,
} from '@/components/group-settings';
import {
  AppText,
  Banner,
  Button,
  EmptyState,
  Icon,
  Row,
  ScrollScreen,
  Section,
  TextField,
} from '@/components/ui';
import { shareMessage } from '@/lib/config';
import { CURRENCIES, currencyInfo, type Debt, type Member, type UpdateGroupBody } from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { useGroup, useStore } from '@/lib/store';
import { radius, spacing, useTheme } from '@/theme';

/** Longest name accepted for a group or a member (the server agrees). */
const NAME_MAX = 60;
/** Letters of the group name needed to confirm its deletion. */
const DELETE_MIN = 5;

/** "Una persona" / "4 personas". */
function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * `UpdateGroupBody` in the shared contract has no `color` yet (it arrives together with the
 * owner level); the group model already has it, so it is sent through this one cast.
 */
function colorPatch(color: string): UpdateGroupBody {
  return { color };
}

export default function GroupSettingsScreen() {
  const { colors } = useTheme();
  const { gid: rawGid } = useLocalSearchParams<{ gid?: string }>();
  const gid = typeof rawGid === 'string' ? rawGid : '';
  const { api, forgetGroup } = useStore();
  const {
    group,
    transactions,
    debts,
    access,
    meId,
    meMember,
    canEditOnline: canEdit,
    archived,
    readOnly,
    loading,
    notFound,
    offline,
    error,
    refresh,
    updateGroup,
    addMember,
    deleteGroup,
    addTransaction,
    setMe,
  } = useGroup(gid);

  const [name, setName] = useState('');
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState<'csv' | 'xlsx' | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [emojiSheet, setEmojiSheet] = useState(false);
  const [colorSheet, setColorSheet] = useState(false);
  const [currencySheet, setCurrencySheet] = useState(false);
  const [meSheet, setMeSheet] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [similarOpen, setSimilarOpen] = useState(false);

  const groupName = group?.name ?? '';
  useEffect(() => {
    setName(groupName);
  }, [groupName]);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const showError = useCallback((e: unknown, title: string) => {
    haptics.error();
    Alert.alert(title, describe(e, 'Vuelve a intentarlo.'));
  }, []);

  // ------------------------------------------------------------------ group fields

  const commitName = useCallback(async () => {
    if (!group) return;
    const next = name.trim();
    if (next === group.name) {
      setName(group.name);
      return;
    }
    if (next.length === 0) {
      haptics.error();
      setName(group.name);
      Alert.alert('Falta el nombre', 'El grupo necesita un nombre.');
      return;
    }
    if (next.length > NAME_MAX) {
      haptics.error();
      setName(group.name);
      Alert.alert('Nombre demasiado largo', `Usa como máximo ${NAME_MAX} caracteres.`);
      return;
    }
    if (!canEdit) {
      setName(group.name);
      return;
    }
    try {
      await updateGroup({ name: next });
      haptics.success();
    } catch (e) {
      setName(group.name);
      showError(e, 'No se pudo cambiar el nombre');
    }
  }, [canEdit, group, name, showError, updateGroup]);

  const chooseEmoji = useCallback(
    async (emoji: string) => {
      setEmojiSheet(false);
      if (!group || !canEdit || emoji === group.emoji) return;
      try {
        await updateGroup({ emoji });
        haptics.success();
      } catch (e) {
        showError(e, 'No se pudo cambiar el icono');
      }
    },
    [canEdit, group, showError, updateGroup],
  );

  const chooseColor = useCallback(
    async (color: string) => {
      setColorSheet(false);
      if (!group || !canEdit || color === group.color) return;
      try {
        await updateGroup(colorPatch(color));
        haptics.success();
      } catch (e) {
        showError(e, 'No se pudo cambiar el color');
      }
    },
    [canEdit, group, showError, updateGroup],
  );

  const chooseCurrency = useCallback(
    async (code: string) => {
      setCurrencySheet(false);
      if (!group || !canEdit || code === group.currency || transactions.length > 0) return;
      try {
        await updateGroup({ currency: code });
        haptics.success();
      } catch (e) {
        showError(e, 'No se pudo cambiar la moneda');
      }
    },
    [canEdit, group, showError, transactions.length, updateGroup],
  );

  const setSwitch = useCallback(
    async (patch: UpdateGroupBody, title: string) => {
      if (!canEdit) return;
      try {
        await updateGroup(patch);
        haptics.success();
      } catch (e) {
        showError(e, title);
      }
    },
    [canEdit, showError, updateGroup],
  );

  // ------------------------------------------------------------------ people

  const openMember = useCallback(
    (member: Member) => {
      router.push(`/g/${gid}/members/${member.id}`);
    },
    [gid],
  );

  const submitAdd = useCallback(
    async (raw: string) => {
      if (!group || !canEdit) return;
      const next = raw.trim();
      if (next.length === 0) {
        haptics.error();
        Alert.alert('Falta el nombre', 'Escribe el nombre de la persona.');
        return;
      }
      if (next.length > NAME_MAX) {
        haptics.error();
        Alert.alert('Nombre demasiado largo', `Usa como máximo ${NAME_MAX} caracteres.`);
        return;
      }
      if (group.members.some((member) => member.name.trim().toLowerCase() === next.toLowerCase())) {
        haptics.error();
        Alert.alert('Nombre repetido', `Ya hay alguien que se llama «${next}» en este grupo.`);
        return;
      }
      setBusy(true);
      try {
        await addMember(next);
        haptics.success();
        setAddOpen(false);
      } catch (e) {
        showError(e, 'No se pudo añadir');
      } finally {
        setBusy(false);
      }
    },
    [addMember, canEdit, group, showError],
  );

  const chooseMe = useCallback(
    (memberId: string) => {
      setMe(memberId);
      setMeSheet(false);
      haptics.success();
    },
    [setMe],
  );

  // ------------------------------------------------------------------ sharing & data

  const shareGroup = useCallback(async () => {
    if (!group) return;
    try {
      const result = await Share.share(
        { message: shareMessage(group.name, gid), title: group.name },
        { dialogTitle: 'Compartir el grupo' },
      );
      if (result.action === Share.sharedAction) haptics.success();
    } catch {
      haptics.error();
      Alert.alert('No se pudo compartir', 'Prueba a copiar el enlace.');
    }
  }, [gid, group]);

  const copyLink = useCallback(async () => {
    try {
      await Clipboard.setStringAsync(shareMessage(group?.name ?? 'Cuadra', gid));
      haptics.success();
      setCopied(true);
      AccessibilityInfo.announceForAccessibility('Enlace copiado');
    } catch {
      haptics.error();
      Alert.alert('No se pudo copiar', 'Prueba a compartir el enlace.');
    }
  }, [gid, group]);

  const exportFile = useCallback(
    async (kind: 'csv' | 'xlsx') => {
      if (!group) return;
      const url = kind === 'csv' ? api.exportCsvUrl(gid) : api.exportXlsxUrl(gid);
      if (Platform.OS === 'web') {
        try {
          await Linking.openURL(url);
        } catch {
          Alert.alert('No se pudo exportar', 'Abre el enlace del grupo en el navegador.');
        }
        return;
      }
      setExporting(kind);
      try {
        const file = await File.downloadFileAsync(
          url,
          new File(Paths.cache, exportFileName(group.name, kind)),
          { idempotent: true },
        );
        haptics.success();
        if (await Sharing.isAvailableAsync()) {
          await Sharing.shareAsync(file.uri, {
            mimeType:
              kind === 'csv'
                ? 'text/csv'
                : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            UTI: kind === 'csv' ? 'public.comma-separated-values-text' : 'org.openxmlformats.spreadsheetml.sheet',
            dialogTitle: `Exportar ${group.name}`,
          });
        }
      } catch (e) {
        showError(e, 'No se pudo exportar');
      } finally {
        setExporting(null);
      }
    },
    [api, gid, group, showError],
  );

  const importBalances = useCallback(
    async (list: Debt[]) => {
      if (!group) return;
      setBusy(true);
      try {
        for (const debt of list) {
          await addTransaction(
            transferInput({ from: debt.from, to: debt.to, amount: debt.amount, currency: group.currency }),
          );
        }
        haptics.success();
        setImportOpen(false);
      } catch (e) {
        showError(e, 'No se pudieron importar los saldos');
      } finally {
        setBusy(false);
      }
    },
    [addTransaction, group, showError],
  );

  // ------------------------------------------------------------------ archiving

  const archiveGroup = useCallback(() => {
    if (!group) return;
    const owner = access === 'owner';
    if (debts.length > 0 && !owner) {
      haptics.warning();
      Alert.alert('Faltan deudas por saldar', 'Solo se puede archivar cuando todas las deudas están saldadas.');
      return;
    }
    Alert.alert(
      'Archivar el grupo',
      debts.length > 0
        ? 'Todavía hay deudas pendientes. El grupo pasará a solo lectura para todo el mundo.'
        : 'El grupo pasará a solo lectura: nadie podrá añadir ni cambiar movimientos hasta que se restaure.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Archivar',
          onPress: async () => {
            setArchiving(true);
            try {
              await updateGroup({ archived: true });
              haptics.success();
            } catch (e) {
              showError(e, 'No se pudo archivar');
            } finally {
              setArchiving(false);
            }
          },
        },
      ],
    );
  }, [access, debts.length, group, showError, updateGroup]);

  const restoreGroup = useCallback(async () => {
    if (!group) return;
    setArchiving(true);
    try {
      await updateGroup({ archived: false });
      haptics.success();
    } catch (e) {
      showError(e, 'No se pudo restaurar');
    } finally {
      setArchiving(false);
    }
  }, [group, showError, updateGroup]);

  // ------------------------------------------------------------------ leaving

  const forget = useCallback(() => {
    Alert.alert(
      'Quitar de este dispositivo',
      'Solo se borra la copia guardada aquí. El grupo sigue existiendo y puedes volver con el enlace.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Quitar',
          style: 'destructive',
          onPress: () => {
            forgetGroup(gid);
            haptics.success();
            if (router.canDismiss()) router.dismissAll();
            else router.replace('/');
          },
        },
      ],
    );
  }, [forgetGroup, gid]);

  const doDeleteGroup = useCallback(async () => {
    setDeleting(true);
    try {
      await deleteGroup();
      haptics.success();
      setDeleteOpen(false);
      if (router.canDismiss()) router.dismissAll();
      else router.replace('/');
    } catch (e) {
      showError(e, 'No se pudo eliminar el grupo');
    } finally {
      setDeleting(false);
    }
  }, [deleteGroup, showError]);

  const startSimilar = useCallback((newGid: string) => {
    setSimilarOpen(false);
    router.replace(`/g/${newGid}`);
  }, []);

  // ------------------------------------------------------------------ render

  const members = group?.members ?? [];
  const activeCount = members.filter((member) => !member.archived).length;
  const hasTransactions = transactions.length > 0;
  const info = currencyInfo(group?.currency ?? 'EUR');
  const isOwner = access === 'owner';
  // Once the server exposes the owner level, debt simplification and reminders are theirs.
  const ownerOnly = !!group?.ownerToken && !isOwner;
  const canManage = access !== 'read';
  const canDelete = access === 'owner' || access === 'edit';
  const deleteMin = Math.min(DELETE_MIN, Math.max(1, group?.name.trim().length ?? DELETE_MIN));
  const colorLabel = GROUP_COLORS.find((color) => color.value === group?.color?.toLowerCase())?.label ?? 'Predeterminado';
  const templates = transactions.filter((tx) => tx.recurrence !== null);

  const meOptions: ChoiceOption[] = [
    ...members
      .filter((member) => !member.archived || member.id === meId)
      .map((member) => ({
        key: member.id,
        label: member.name,
        leading: <MemberAvatar member={member} size={28} gid={gid} />,
        selected: member.id === meId,
      })),
    { key: '', label: 'Solo estoy mirando', selected: meId === '' },
  ];

  return (
    <>
      <Stack.Screen options={{ title: 'Ajustes del grupo' }} />
      <ScrollScreen>
        {group ? (
          <>
            {readOnly ? (
              <Banner
                tone="info"
                icon={{ ios: 'eye', android: 'visibility' }}
                text="Solo lectura: puedes ver el grupo, pero no cambiar nada de lo que hay aquí."
              />
            ) : archived ? (
              <Banner
                tone="warning"
                icon={{ ios: 'archivebox', android: 'archive' }}
                text="Este grupo está archivado: es de solo lectura hasta que lo restaures."
              />
            ) : offline ? (
              <Banner
                tone="warning"
                icon={{ ios: 'wifi.slash', android: 'wifi_off' }}
                text="Sin conexión: los cambios están desactivados."
              />
            ) : null}

            <Section
              header="Grupo"
              footer={
                hasTransactions
                  ? 'La moneda no se puede cambiar cuando ya hay movimientos.'
                  : 'Todos los saldos se calculan en esta moneda.'
              }
            >
              <TextField
                value={name}
                onChangeText={setName}
                onBlur={() => void commitName()}
                onSubmitEditing={() => void commitName()}
                placeholder="Nombre del grupo"
                maxLength={NAME_MAX}
                returnKeyType="done"
                autoCorrect={false}
                editable={canEdit}
                accessibilityLabel="Nombre del grupo"
              />
              <Row
                title="Icono"
                leading={<AppText style={{ fontSize: 26, lineHeight: 32 }}>{group.emoji}</AppText>}
                chevron
                onPress={() => {
                  haptics.selection();
                  setEmojiSheet(true);
                }}
                disabled={!canEdit}
                accessibilityLabel={`Icono del grupo: ${group.emoji}`}
                accessibilityHint="Elige otro emoji"
              />
              <Row
                title="Color"
                value={colorLabel}
                leading={
                  <View
                    style={[
                      styles.swatch,
                      { backgroundColor: group.color ?? colors.tint, borderColor: colors.separator },
                    ]}
                  />
                }
                chevron
                onPress={() => {
                  haptics.selection();
                  setColorSheet(true);
                }}
                disabled={!canEdit}
                accessibilityLabel={`Color del grupo: ${colorLabel}`}
                accessibilityHint="Elige otro color"
              />
              <Row
                title="Moneda"
                value={`${info.code} · ${info.symbol}`}
                chevron={!hasTransactions}
                onPress={hasTransactions ? undefined : () => setCurrencySheet(true)}
                disabled={hasTransactions || !canEdit}
                accessibilityLabel={
                  hasTransactions ? `Moneda: ${info.name}. No se puede cambiar` : `Moneda: ${info.name}`
                }
                accessibilityHint={hasTransactions ? undefined : 'Elige la moneda del grupo'}
              />
            </Section>

            <Section
              header="Personas"
              separatorInset={64}
              footer={`${count(activeCount, 'activa', 'activas')}. Toca a alguien para su foto, su «cuenta como» y sus datos de pago.`}
            >
              {members.map((member) => {
                const isMe = member.id === meId;
                return (
                  <Row
                    key={member.id}
                    title={isMe ? `${member.name} (tú)` : member.name}
                    subtitle={member.archived ? 'Archivada: no aparece en movimientos nuevos' : undefined}
                    leading={<MemberAvatar member={member} size={36} gid={gid} />}
                    chevron
                    onPress={() => openMember(member)}
                    accessibilityLabel={`${member.name}${isMe ? ', tú' : ''}${member.archived ? ', archivada' : ''}`}
                    accessibilityHint="Abre su ficha"
                  />
                );
              })}
              <Row
                title="Añadir persona"
                action
                leading={<Icon ios="person.badge.plus" android="person_add" size={22} />}
                onPress={() => {
                  if (!canEdit) return;
                  setAddOpen(true);
                }}
                disabled={!canEdit}
                accessibilityLabel="Añadir persona"
              />
            </Section>

            <Section header="Tú" footer="Cuadra usa esto para enseñarte tu parte de cada movimiento.">
              <Row
                title="Soy…"
                value={meMember ? meMember.name : meId === '' ? 'Solo estoy mirando' : 'Sin elegir'}
                chevron
                onPress={() => setMeSheet(true)}
                accessibilityLabel={`Soy: ${meMember ? meMember.name : meId === '' ? 'Solo estoy mirando' : 'sin elegir'}`}
                accessibilityHint="Elige quién eres en el grupo"
              />
            </Section>

            <Section
              header="Ajustes"
              footer={
                ownerOnly
                  ? 'Solo quien administra el grupo puede cambiar estos ajustes.'
                  : 'Con «Simplificar deudas» puede que acabes pagando a alguien a quien no debes directamente. Los recordatorios avisan como mucho una vez por semana.'
              }
            >
              <SwitchRow
                title="Simplificar deudas"
                subtitle="El mínimo número de pagos posible"
                value={group.simplifyDebts}
                onValueChange={(value) =>
                  void setSwitch({ simplifyDebts: value }, 'No se pudo cambiar la simplificación')
                }
                disabled={!canEdit || ownerOnly}
                accessibilityHint="Cuando está activado, puede que pagues a alguien a quien no debes directamente"
              />
              <SwitchRow
                title="Recordatorios de deudas antiguas"
                subtitle="Avisa por notificación a quien deba dinero"
                value={group.reminders}
                onValueChange={(value) => void setSwitch({ reminders: value }, 'No se pudo cambiar los recordatorios')}
                disabled={!canEdit || ownerOnly}
              />
            </Section>

            <Section header="Organizar">
              <Row
                title="Categorías"
                chevron
                leading={<Icon ios="tag" android="label" size={20} />}
                value={group.customCategories.length > 0 ? `${group.customCategories.length} propias` : undefined}
                onPress={() => router.push(`/g/${gid}/categories`)}
                accessibilityLabel="Categorías"
                accessibilityHint="Categorías propias y autocategorización"
              />
              <Row
                title="Tipos de cambio"
                chevron
                leading={<Icon ios="arrow.left.arrow.right" android="currency_exchange" size={20} />}
                onPress={() => router.push(`/g/${gid}/rates`)}
                accessibilityLabel="Tipos de cambio"
                accessibilityHint="Cambios de las monedas del grupo"
              />
              <Row
                title="Compartir y permisos"
                chevron
                leading={<Icon ios="lock" android="lock" size={20} />}
                onPress={() => router.push(`/g/${gid}/sharing`)}
                accessibilityLabel="Compartir y permisos"
                accessibilityHint="Enlaces para editar, solo ver o administrar"
              />
            </Section>

            <Section
              header="Compartir"
              footer="Quien tenga el enlace de edición puede ver y cambiar el grupo. Para los demás enlaces, entra en «Compartir y permisos»."
            >
              <Row
                title="Compartir enlace"
                action
                leading={<Icon ios="square.and.arrow.up" android="share" size={20} />}
                onPress={() => void shareGroup()}
                accessibilityLabel="Compartir el enlace del grupo"
              />
              <Row
                title={copied ? 'Copiado' : 'Copiar enlace'}
                action
                leading={
                  <Icon ios={copied ? 'checkmark' : 'doc.on.doc'} android={copied ? 'check' : 'content_copy'} size={20} />
                }
                onPress={() => void copyLink()}
                accessibilityLabel={copied ? 'Enlace copiado' : 'Copiar el enlace del grupo'}
              />
            </Section>

            <Section
              header="Datos"
              footer="El CSV y el Excel incluyen los movimientos, los saldos, los pagos sugeridos y los totales por categoría y por persona."
            >
              <Row
                title="Exportar a CSV"
                action
                leading={<Icon ios="doc.text" android="download" size={20} />}
                value={exporting === 'csv' ? <ActivityIndicator size="small" /> : undefined}
                onPress={() => void exportFile('csv')}
                disabled={exporting !== null}
                accessibilityLabel="Exportar los movimientos a CSV"
              />
              <Row
                title="Exportar a Excel (.xlsx)"
                action
                leading={<Icon ios="tray.and.arrow.up" android="upload" size={20} />}
                value={exporting === 'xlsx' ? <ActivityIndicator size="small" /> : undefined}
                onPress={() => void exportFile('xlsx')}
                disabled={exporting !== null}
                accessibilityLabel="Exportar los movimientos a Excel"
              />
              <Row
                title="Importar saldos"
                action
                leading={<Icon ios="tray.and.arrow.down" android="arrow_downward" size={20} />}
                onPress={() => setImportOpen(true)}
                disabled={!canEdit}
                accessibilityLabel="Importar saldos"
                accessibilityHint="Escribe lo que debe o le deben cada persona"
              />
            </Section>

            <Section
              header="Nuevo grupo"
              footer="Copia las personas, las deudas actuales como «Saldo importado» y los movimientos periódicos en un grupo nuevo."
            >
              <Row
                title="Empezar un grupo similar"
                action
                leading={<Icon ios="folder.badge.plus" android="folder" size={20} />}
                subtitle={templates.length > 0 ? `${count(templates.length, 'movimiento periódico', 'movimientos periódicos')}` : undefined}
                onPress={() => setSimilarOpen(true)}
                disabled={!canManage}
                accessibilityLabel="Empezar un grupo similar"
              />
            </Section>

            <Section
              header="Archivar"
              footer={
                archived
                  ? 'El grupo está archivado: nadie puede cambiar nada hasta que lo restaures.'
                  : 'Se puede archivar cuando todas las deudas están saldadas. Un grupo archivado no admite cambios.'
              }
            >
              {archived ? (
                <Row
                  title="Restaurar el grupo"
                  action
                  leading={<Icon ios="arrow.counterclockwise" android="unarchive" size={20} />}
                  value={archiving ? <ActivityIndicator size="small" /> : undefined}
                  onPress={() => void restoreGroup()}
                  disabled={!canManage || archiving}
                  accessibilityLabel="Restaurar el grupo"
                />
              ) : (
                <Row
                  title="Archivar el grupo"
                  action
                  leading={<Icon ios="archivebox" android="archive" size={20} />}
                  value={archiving ? <ActivityIndicator size="small" /> : undefined}
                  onPress={archiveGroup}
                  disabled={!canEdit || archiving}
                  accessibilityLabel="Archivar el grupo"
                  accessibilityHint={
                    debts.length > 0 ? 'Primero hay que saldar todas las deudas' : 'Deja el grupo en solo lectura'
                  }
                />
              )}
            </Section>

            <Section
              header="Zona peligrosa"
              footer={
                canDelete
                  ? 'Quitar el grupo solo borra la copia de este dispositivo: el grupo sigue existiendo y puedes volver con el enlace.'
                  : 'Quitar el grupo solo borra la copia de este dispositivo. Con un enlace de solo lectura no se puede eliminar para todos.'
              }
            >
              <Row
                title="Quitar de este dispositivo"
                destructive
                leading={<Icon ios="rectangle.portrait.and.arrow.right" android="logout" size={20} color={colors.negative} />}
                onPress={forget}
                accessibilityLabel="Quitar el grupo de este dispositivo"
              />
              <Row
                title="Eliminar grupo para todos"
                destructive
                leading={<Icon ios="trash" android="delete" size={20} color={colors.negative} />}
                value={deleting ? <ActivityIndicator size="small" /> : undefined}
                onPress={() => setDeleteOpen(true)}
                disabled={!canDelete || deleting}
                accessibilityLabel="Eliminar el grupo para todos"
                accessibilityHint="Borra el grupo y sus movimientos para todo el mundo"
              />
            </Section>

            <EmojiSheet
              visible={emojiSheet}
              value={group.emoji}
              onSelect={(emoji) => void chooseEmoji(emoji)}
              onClose={() => setEmojiSheet(false)}
            />

            <ColorSheet
              visible={colorSheet}
              value={group.color}
              onSelect={(color) => void chooseColor(color)}
              onClose={() => setColorSheet(false)}
            />

            <ChoiceSheet
              visible={currencySheet}
              title="Moneda"
              message="Todos los saldos se calculan en esta moneda."
              options={CURRENCIES.map((currency) => ({
                key: currency.code,
                label: currency.name,
                subtitle: `${currency.code} · ${currency.symbol}`,
                selected: currency.code === group.currency,
              }))}
              onSelect={(code) => void chooseCurrency(code)}
              onClose={() => setCurrencySheet(false)}
            />

            <ChoiceSheet
              visible={meSheet}
              title="Soy…"
              message="Cuadra usa esto para enseñarte tu parte de cada movimiento."
              options={meOptions}
              onSelect={chooseMe}
              onClose={() => setMeSheet(false)}
            />

            <PromptSheet
              visible={addOpen}
              title="Añadir persona"
              label="Nombre"
              placeholder="Nombre de la persona"
              maxLength={NAME_MAX}
              confirmLabel="Añadir"
              busy={busy}
              validate={(value) => {
                const next = value.trim();
                if (next.length === 0) return 'Escribe un nombre.';
                if (members.some((member) => member.name.trim().toLowerCase() === next.toLowerCase())) {
                  return 'Ya hay alguien con ese nombre en el grupo.';
                }
                return null;
              }}
              onSubmit={(value) => void submitAdd(value)}
              onClose={() => setAddOpen(false)}
            />

            <PromptSheet
              visible={deleteOpen}
              title="Eliminar el grupo"
              message={`Se borran el grupo, sus ${count(transactions.length, 'movimiento', 'movimientos')} y sus saldos para todo el mundo. No se puede deshacer.`}
              label={`Escribe al menos ${deleteMin} ${deleteMin === 1 ? 'letra' : 'letras'} del nombre («${group.name}») para confirmar`}
              placeholder={group.name}
              maxLength={NAME_MAX}
              autoCapitalize="none"
              confirmLabel="Eliminar grupo"
              destructive
              busy={deleting}
              validate={(value) => {
                const typed = value.trim().toLowerCase();
                if (typed.length < deleteMin) return `Escribe al menos ${deleteMin} ${deleteMin === 1 ? 'letra' : 'letras'}.`;
                return group.name.toLowerCase().startsWith(typed) ? null : 'No coincide con el nombre del grupo.';
              }}
              onSubmit={() => void doDeleteGroup()}
              onClose={() => {
                if (!deleting) setDeleteOpen(false);
              }}
            />

            <ImportBalancesSheet
              visible={importOpen}
              group={group}
              gid={gid}
              busy={busy}
              onSubmit={(list) => void importBalances(list)}
              onClose={() => {
                if (!busy) setImportOpen(false);
              }}
            />

            <SimilarGroupSheet
              visible={similarOpen}
              gid={gid}
              group={group}
              debts={debts}
              templates={templates}
              onClose={() => setSimilarOpen(false)}
              onDone={startSimilar}
            />
          </>
        ) : notFound ? (
          <EmptyState
            emoji="🔗"
            title="Este grupo ya no existe"
            message="Revisa el enlace o pide uno nuevo a quien te lo mandó."
            action={<Button title="Volver" variant="tinted" onPress={() => router.replace('/')} />}
          />
        ) : loading || !error ? (
          <View style={styles.center}>
            <ActivityIndicator />
            <AppText color="secondary">Cargando ajustes…</AppText>
          </View>
        ) : (
          <View style={{ gap: spacing.md, paddingTop: spacing.lg }}>
            <Banner
              tone="warning"
              icon={{ ios: 'wifi.slash', android: 'wifi_off' }}
              text={offline ? 'Sin conexión con el servidor. Vuelve a intentarlo cuando tengas red.' : error}
            />
            <Button
              title="Reintentar"
              variant="tinted"
              onPress={() => void refresh()}
              style={{ marginHorizontal: spacing.lg }}
            />
          </View>
        )}
      </ScrollScreen>
    </>
  );
}

const styles = StyleSheet.create({
  swatch: { width: 26, height: 26, borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth },
  center: { alignItems: 'center', gap: spacing.md, paddingTop: spacing.xxl * 2 },
});
