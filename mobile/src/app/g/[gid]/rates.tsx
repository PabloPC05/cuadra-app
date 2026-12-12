// «Tipos de cambio»: every currency the group has used, with the live rate of the day and
// the fixed rate the group chose. A fixed rate is only a prefill for new movements until you
// apply it to the ones already saved, which is a separate, confirmed action.

import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, View } from 'react-native';

import { BulkProgress, RateSheet, describe, inputFrom, rateText } from '@/components/group-settings';
import { AppText, Banner, Button, EmptyState, Icon, Row, ScrollScreen, Section } from '@/components/ui';
import { dayLabel } from '@/lib/dates';
import { currencyInfo, rateBetween, type CurrencyCode, type RatesTable } from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { useGroup } from '@/lib/store';
import { spacing } from '@/theme';

interface Progress {
  code: CurrencyCode;
  done: number;
  total: number;
}

export default function RatesScreen() {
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
    getRates,
  } = useGroup(gid);

  const [table, setTable] = useState<RatesTable | null>(null);
  const [loadingRates, setLoadingRates] = useState(false);
  const [open, setOpen] = useState<CurrencyCode | null>(null);
  const [sheetProgress, setSheetProgress] = useState<{ done: number; total: number } | null>(null);
  const [allProgress, setAllProgress] = useState<Progress | null>(null);
  const [saving, setSaving] = useState(false);

  const target = group?.currency ?? '';
  const fixedRates = group?.fixedRates ?? {};

  useEffect(() => {
    if (!target) return undefined;
    let cancelled = false;
    setLoadingRates(true);
    void getRates(target).then((result) => {
      if (cancelled) return;
      setTable(result);
      setLoadingRates(false);
    });
    return () => {
      cancelled = true;
    };
  }, [getRates, target]);

  /** Currencies used by the movements (or already fixed), never the group currency. */
  const currencies = useMemo(() => {
    const codes = new Set<CurrencyCode>();
    for (const tx of transactions) if (tx.currency !== target) codes.add(tx.currency);
    for (const code of Object.keys(fixedRates)) if (code !== target) codes.add(code);
    return [...codes].sort();
  }, [fixedRates, target, transactions]);

  const liveRateOf = useCallback(
    (code: CurrencyCode) => (table ? rateBetween(table, code, target) : null),
    [table, target],
  );

  const countOf = useCallback(
    (code: CurrencyCode) => transactions.filter((tx) => tx.currency === code).length,
    [transactions],
  );

  const showError = useCallback((e: unknown, title: string) => {
    haptics.error();
    Alert.alert(title, describe(e, 'Vuelve a intentarlo.'));
  }, []);

  const saveFixed = useCallback(
    async (code: CurrencyCode, rate: number | null) => {
      setSaving(true);
      try {
        const next: Record<CurrencyCode, number> = {};
        for (const [key, value] of Object.entries(fixedRates)) {
          if (key !== code) next[key] = value;
        }
        if (rate !== null) next[code] = rate;
        await updateGroup({ fixedRates: next });
        haptics.success();
        setOpen(null);
      } catch (e) {
        showError(e, 'No se pudo guardar el cambio');
      } finally {
        setSaving(false);
      }
    },
    [fixedRates, showError, updateGroup],
  );

  /** Rewrites `rate` on every movement of that currency, one by one, showing progress. */
  const applyTo = useCallback(
    async (code: CurrencyCode, rate: number, onProgress: (progress: { done: number; total: number } | null) => void) => {
      const list = transactions.filter((tx) => tx.currency === code && tx.rate !== rate);
      onProgress({ done: 0, total: list.length });
      try {
        for (const [index, tx] of list.entries()) {
          await updateTransaction(tx.id, { ...inputFrom(tx), rate });
          onProgress({ done: index + 1, total: list.length });
        }
        haptics.success();
      } catch (e) {
        showError(e, 'No se pudieron cambiar todos los movimientos');
      } finally {
        // Clearing it also re-enables closing the sheet; the haptic and the counts are the
        // feedback that it worked.
        onProgress(null);
      }
    },
    [showError, transactions, updateTransaction],
  );

  const askApplyExisting = useCallback(
    (code: CurrencyCode, rate: number) => {
      const count = transactions.filter((tx) => tx.currency === code && tx.rate !== rate).length;
      if (count === 0) {
        haptics.warning();
        Alert.alert('Nada que cambiar', `Los movimientos en ${code} ya usan ese cambio.`);
        return;
      }
      Alert.alert(
        `Aplicar el cambio a ${count === 1 ? '1 movimiento' : `${count} movimientos`}`,
        `Todos los movimientos en ${code} pasarán a usar 1 ${code} = ${rateText(rate)} ${target}. Los importes en ${code} no cambian.`,
        [
          { text: 'Cancelar', style: 'cancel' },
          {
            text: 'Aplicar',
            onPress: () => void applyTo(code, rate, setSheetProgress),
          },
        ],
      );
    },
    [applyTo, target, transactions],
  );

  const askApplyAll = useCallback(async () => {
    const pending = currencies
      .map((code) => ({ code, rate: fixedRates[code] ?? liveRateOf(code) ?? null }))
      .filter((entry): entry is { code: CurrencyCode; rate: number } => entry.rate !== null)
      .map((entry) => ({ ...entry, count: transactions.filter((tx) => tx.currency === entry.code && tx.rate !== entry.rate).length }))
      .filter((entry) => entry.count > 0);

    if (pending.length === 0) {
      haptics.warning();
      Alert.alert('Nada que cambiar', 'Todos los movimientos ya usan el cambio actual.');
      return;
    }
    const total = pending.reduce((sum, entry) => sum + entry.count, 0);
    Alert.alert(
      'Cambiar todos los tipos de cambio',
      `${total === 1 ? '1 movimiento pasará' : `${total} movimientos pasarán`} al cambio fijado de cada moneda. Los importes en su moneda no cambian.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Cambiar',
          onPress: () => {
            void (async () => {
              let sent = 0;
              for (const entry of pending) {
                const list = transactions.filter((tx) => tx.currency === entry.code && tx.rate !== entry.rate);
                for (const tx of list) {
                  setAllProgress({ code: entry.code, done: sent, total });
                  try {
                    await updateTransaction(tx.id, { ...inputFrom(tx), rate: entry.rate });
                  } catch (e) {
                    showError(e, 'No se pudieron cambiar todos los movimientos');
                    setAllProgress(null);
                    return;
                  }
                  sent += 1;
                  setAllProgress({ code: entry.code, done: sent, total });
                }
              }
              haptics.success();
              setAllProgress(null);
            })();
          },
        },
      ],
    );
  }, [currencies, fixedRates, liveRateOf, showError, transactions, updateTransaction]);

  const openFixed = open ? fixedRates[open] : undefined;
  const openLive = open ? liveRateOf(open) : null;

  return (
    <>
      <Stack.Screen options={{ title: 'Tipos de cambio' }} />
      <ScrollScreen>
        {group ? (
          <>
            {readOnly ? (
              <Banner
                tone="info"
                icon={{ ios: 'eye', android: 'visibility' }}
                text="Solo lectura: puedes ver los cambios, pero no cambiarlos."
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

            {currencies.length === 0 ? (
              <EmptyState
                emoji="💱"
                title="Todo en euros"
                message={`Todos los movimientos están en ${currencyInfo(target).name}. En cuanto añadas uno en otra moneda aparecerá aquí.`}
              />
            ) : (
              <>
                <Section
                  header="Monedas del grupo"
                  footer={
                    table
                      ? `Cambios del ${dayLabel(table.date)}. Un tipo fijo se usa al crear movimientos nuevos; para los ya guardados, aplícalo desde cada moneda.`
                      : loadingRates
                        ? 'Buscando el cambio del día…'
                        : 'No se pudo consultar el cambio del día. Puedes fijar un tipo a mano.'
                  }
                >
                  {currencies.map((code) => {
                    const info = currencyInfo(code);
                    const live = liveRateOf(code);
                    const fixed = fixedRates[code];
                    const count = countOf(code);
                    return (
                      <Row
                        key={code}
                        title={`${info.name} (${code})`}
                        subtitle={
                          fixed !== undefined
                            ? `Tipo fijo: 1 ${code} = ${rateText(fixed)} ${target}`
                            : live !== null
                              ? `Cambio de hoy: 1 ${code} = ${rateText(live)} ${target}`
                              : 'Sin cambio disponible'
                        }
                        value={`${count} ${count === 1 ? 'movimiento' : 'movimientos'}`}
                        chevron
                        onPress={() => {
                          haptics.selection();
                          setOpen(code);
                        }}
                        disabled={!canEdit}
                        accessibilityLabel={`${info.name}, ${code}. ${fixed !== undefined ? 'Tipo fijo' : 'Automático'}`}
                        accessibilityHint="Cambiar el tipo de cambio"
                      />
                    );
                  })}
                </Section>

                <Section
                  header="Todos a la vez"
                  footer="Útil cuando el grupo entero pasa a usar un cambio fijo. Solo se puede volver atrás movimiento a movimiento."
                >
                  <Row
                    title="Cambiar todos los tipos de cambio a la vez"
                    action
                    leading={<Icon ios="arrow.left.arrow.right" android="currency_exchange" size={20} />}
                    onPress={() => void askApplyAll()}
                    disabled={!canEdit || allProgress !== null}
                    accessibilityLabel="Cambiar todos los tipos de cambio"
                    accessibilityHint="Aplica el cambio actual a todos los movimientos de cada moneda"
                  />
                  {allProgress ? (
                    <View style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.md }}>
                      <BulkProgress done={allProgress.done} total={allProgress.total} label={`Cambiando ${allProgress.code}`} />
                    </View>
                  ) : null}
                </Section>
              </>
            )}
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
            <AppText color="secondary">Cargando cambios…</AppText>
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

      {open ? (
        <RateSheet
          visible
          currency={open}
          target={target}
          liveRate={openLive}
          fixedRate={openFixed}
          usedBy={countOf(open)}
          busy={saving || sheetProgress !== null}
          progress={sheetProgress}
          onSave={(rate) => void saveFixed(open, rate)}
          onApplyExisting={(rate) => askApplyExisting(open, rate)}
          onClose={() => {
            if (sheetProgress) return;
            setOpen(null);
          }}
        />
      ) : null}
    </>
  );
}
