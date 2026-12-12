// «Categorías»: the built-in list (fixed) and the group's own categories (emoji, name and
// colour), plus the bulk «Autocategorizar». Custom categories have keys "c_…" so renaming
// one never orphans the movements that use it.

import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native';

import { AutoCategorySheet, CategorySheet, describe } from '@/components/group-settings';
import { AppText, Banner, Button, EmptyState, Icon, Row, ScrollScreen, Section } from '@/components/ui';
import { CATEGORIES, todayISO, type Category } from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { useGroup } from '@/lib/store';
import { radius, spacing } from '@/theme';

const CUSTOM_MAX = 30;

/** `Row` leading: the emoji plus a small colour dot, so the colour is visible at a glance. */
function CategoryLeading({ category }: { category: Category }) {
  return (
    <View style={styles.leading}>
      <AppText style={{ fontSize: 22, lineHeight: 28 }}>{category.emoji}</AppText>
      {category.color ? (
        <View style={[styles.dot, { backgroundColor: category.color }]} />
      ) : null}
    </View>
  );
}

export default function CategoriesScreen() {
  const { gid: rawGid } = useLocalSearchParams<{ gid?: string }>();
  const gid = typeof rawGid === 'string' ? rawGid : '';
  const {
    group,
    transactions,
    canEditOnline: canEdit,
    archived,
    readOnly,
    offline,
    loading,
    notFound,
    error,
    refresh,
    updateGroup,
    updateTransaction,
  } = useGroup(gid);

  const [editing, setEditing] = useState<Category | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [autoOpen, setAutoOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const showError = useCallback((e: unknown, title: string) => {
    haptics.error();
    Alert.alert(title, describe(e, 'Vuelve a intentarlo.'));
  }, []);

  const custom = group?.customCategories ?? [];

  const save = useCallback(
    async (category: Category) => {
      if (!group) return;
      const exists = group.customCategories.some((entry) => entry.key === category.key);
      const next = exists
        ? group.customCategories.map((entry) => (entry.key === category.key ? category : entry))
        : [...group.customCategories, category];
      setSaving(true);
      try {
        await updateGroup({ customCategories: next });
        haptics.success();
        setSheetOpen(false);
        setEditing(null);
      } catch (e) {
        showError(e, 'No se pudo guardar la categoría');
      } finally {
        setSaving(false);
      }
    },
    [group, showError, updateGroup],
  );

  const remove = useCallback(
    (category: Category) => {
      if (!group) return;
      Alert.alert(
        `¿Eliminar «${category.label}»?`,
        'Los movimientos que la usaban pasarán a «Otros».',
        [
          { text: 'Cancelar', style: 'cancel' },
          {
            text: 'Eliminar',
            style: 'destructive',
            onPress: async () => {
              setSaving(true);
              try {
                await updateGroup({
                  customCategories: group.customCategories.filter((entry) => entry.key !== category.key),
                });
                haptics.success();
                setSheetOpen(false);
                setEditing(null);
              } catch (e) {
                haptics.error();
                showError(e, 'No se pudo eliminar la categoría');
              } finally {
                setSaving(false);
              }
            },
          },
        ],
      );
    },
    [group, showError, updateGroup],
  );

  const openNew = useCallback(() => {
    if (!canEdit) return;
    if (custom.length >= CUSTOM_MAX) {
      haptics.warning();
      Alert.alert('Sin espacio', `Puedes tener como máximo ${CUSTOM_MAX} categorías propias.`);
      return;
    }
    setEditing(null);
    setSheetOpen(true);
  }, [canEdit, custom.length]);

  const builtIn = CATEGORIES.filter((category) => category.key !== 'transfer');

  return (
    <>
      <Stack.Screen options={{ title: 'Categorías' }} />
      <ScrollScreen>
        {group ? (
          <>
            {readOnly ? (
              <Banner
                tone="info"
                icon={{ ios: 'eye', android: 'visibility' }}
                text="Solo lectura: puedes ver las categorías, pero no cambiarlas."
              />
            ) : archived ? (
              <Banner
                tone="warning"
                icon={{ ios: 'archivebox', android: 'archive' }}
                text="El grupo está archivado: restáuralo en los ajustes del grupo para cambiar algo."
              />
            ) : offline ? (
              <Banner tone="warning" icon={{ ios: 'wifi.slash', android: 'wifi_off' }} text="Sin conexión: los cambios están desactivados." />
            ) : null}

            <Section
              header="Propias"
              separatorInset={64}
              footer={
                custom.length === 0
                  ? 'Crea categorías con su propio icono y color para las cosas de este grupo'
                  : `${custom.length} de ${CUSTOM_MAX}. Puedes cambiar el nombre sin perder los movimientos ya clasificados.`
              }
            >
              {custom.map((category) => (
                <Row
                  key={category.key}
                  title={category.label}
                  leading={<CategoryLeading category={category} />}
                  chevron
                  onPress={() => {
                    if (!canEdit) return;
                    setEditing(category);
                    setSheetOpen(true);
                  }}
                  disabled={!canEdit}
                  accessibilityLabel={`${category.label}, categoría propia`}
                  accessibilityHint="Editar o eliminar la categoría"
                />
              ))}
              <Row
                title="Añadir categoría"
                action
                leading={<Icon ios="folder.badge.plus" android="folder" size={20} />}
                onPress={openNew}
                disabled={!canEdit}
                accessibilityLabel="Añadir categoría"
              />
            </Section>

            <Section
              header="Autocategorizar"
              footer="Cuadra adivina la categoría por el concepto y por cómo has clasificado antes movimientos parecidos. Antes de cambiar nada te enseña cuántos movimientos tocaría."
            >
              <Row
                title="Autocategorizar movimientos…"
                action
                leading={<Icon ios="wand.and.stars" android="auto_awesome" size={20} />}
                onPress={() => setAutoOpen(true)}
                disabled={!canEdit || transactions.length === 0}
                accessibilityLabel="Autocategorizar movimientos"
                accessibilityHint="Aplica la categoría que Cuadra adivina a varios movimientos a la vez"
              />
            </Section>

            <Section
              header="Integradas"
              separatorInset={56}
              footer="Vienen con Cuadra y no se pueden cambiar. Si quieres una propia, créala en «Propias»."
            >
              {builtIn.map((category) => (
                <Row
                  key={category.key}
                  title={category.label}
                  leading={<CategoryLeading category={category} />}
                  accessibilityLabel={category.label}
                />
              ))}
            </Section>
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
            <AppText color="secondary">Cargando categorías…</AppText>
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

      {group ? (
        <>
          <CategorySheet
            visible={sheetOpen}
            category={editing}
            busy={saving}
            onSave={(category) => void save(category)}
            onDelete={remove}
            onClose={() => {
              if (saving) return;
              setSheetOpen(false);
              setEditing(null);
            }}
          />
          <AutoCategorySheet
            visible={autoOpen}
            group={group}
            transactions={transactions}
            today={todayISO()}
            onApply={(tid, input) => updateTransaction(tid, input)}
            onClose={() => setAutoOpen(false)}
          />
        </>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  leading: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 10, height: 10, borderRadius: radius.pill },
  center: { alignItems: 'center', gap: spacing.md, paddingTop: spacing.xxl * 2 },
});
