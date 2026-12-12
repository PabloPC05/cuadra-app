// «Datos de pago» of the member who receives a payment, shown inside the settle sheet:
// copy any value to the clipboard, open PayPal / Revolut / the Lightning wallet with the
// amount already filled in, and a SEPA (EPC) QR code for the bank app when there is an
// IBAN and the currency is euros.

import * as Clipboard from 'expo-clipboard';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Linking, Pressable, StyleSheet, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';

import { AppText, Button, Icon, Row, Section } from '@/components/ui';
import {
  formatMoney,
  parsePaymentInfo,
  type Cents,
  type CurrencyCode,
  type Member,
  type PaymentMethod,
} from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { epcQrPayload, lightningUri, paypalUrl } from '@/lib/payments';
import { MIN_TOUCH, radius, SCREEN_MARGIN, spacing, useTheme } from '@/theme';

const METHOD_LABELS: Record<PaymentMethod['kind'], string> = {
  iban: 'Transferencia (IBAN)',
  bizum: 'Bizum',
  paypal: 'PayPal',
  lightning: 'Lightning',
  revolut: 'Revolut',
  url: 'Enlace de pago',
  text: 'Indicaciones',
};

/**
 * Link to open for a method. PayPal and Lightning are rebuilt from the raw value so the
 * amount always travels with the link; the rest use the URL parsePaymentInfo found.
 */
function openUrlOf(method: PaymentMethod, amountCents: Cents, currency: CurrencyCode): string | null {
  if (method.kind === 'paypal') return paypalUrl(method.copy, amountCents, currency) ?? method.url ?? null;
  if (method.kind === 'lightning') return lightningUri(method.copy) ?? method.url ?? null;
  if (method.kind === 'revolut' || method.kind === 'url') return method.url ?? method.copy;
  return method.url ?? null;
}

function openLabel(kind: PaymentMethod['kind']): string {
  switch (kind) {
    case 'paypal': return 'Abrir PayPal';
    case 'revolut': return 'Abrir Revolut';
    case 'lightning': return 'Abrir cartera';
    case 'url': return 'Abrir enlace';
    default: return 'Abrir';
  }
}

export interface PaymentDetailsProps {
  /** Who receives the money. */
  creditor: Member | null;
  /** Payment amount in group cents; 0 while the amount is empty or invalid. */
  amountCents: Cents;
  currency: CurrencyCode;
  /** Text for the SEPA QR remittance field (concept of the payment). */
  remittance?: string;
  /** Opens the creditor's member screen to add their payment details. */
  onOpenPaymentSettings?: () => void;
}

export function PaymentDetails({ creditor, amountCents, currency, remittance, onOpenPaymentSettings }: PaymentDetailsProps) {
  const { colors } = useTheme();
  const name = creditor?.name ?? 'Esta persona';
  const methods = useMemo(
    () => (creditor ? parsePaymentInfo(creditor.paymentInfo ?? '', amountCents > 0 ? amountCents : undefined, currency) : []),
    [amountCents, creditor, currency],
  );
  const iban = methods.find((method) => method.kind === 'iban') ?? null;
  const qr = useMemo(() => {
    if (!iban || currency !== 'EUR' || amountCents <= 0 || !creditor) return null;
    try {
      return epcQrPayload({
        name: creditor.name,
        iban: iban.copy,
        amountCents,
        currency,
        remittance: remittance ?? 'Cuadra',
      });
    } catch {
      return null;
    }
  }, [amountCents, creditor, currency, iban, remittance]);

  if (!creditor) return null;

  if (methods.length === 0) {
    return (
      <View>
        <Section header="Datos de pago" separatorInset={16}>
          <Row
            title={`${name} no ha añadido sus datos de pago`}
            subtitle="Pídeselos o apunta el pago igualmente."
          />
        </Section>
        {onOpenPaymentSettings ? (
          <View style={styles.emptyAction}>
            <Button
              title="Añadir datos de pago"
              variant="tinted"
              size="medium"
              icon={{ ios: 'person.crop.circle.badge.plus', android: 'person_add' }}
              onPress={onOpenPaymentSettings}
              accessibilityHint={`Abre la ficha de ${name} para apuntar su IBAN, Bizum o PayPal`}
            />
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <View>
      <Section
        header="Datos de pago"
        separatorInset={16}
        footer={amountCents > 0 ? 'El importe ya va puesto en los enlaces y en el código QR.' : undefined}
      >
        {methods.map((method) => (
          <MethodRow
            key={`${method.kind}-${method.copy}`}
            method={method}
            payeeName={name}
            url={openUrlOf(method, amountCents, currency)}
          />
        ))}
      </Section>

      {qr ? (
        <View
          accessible
          accessibilityLabel={`Código QR SEPA para pagar ${formatMoney(amountCents, currency)} a ${name}. Escanéalo con la app de tu banco.`}
          style={[styles.qrCard, { backgroundColor: colors.card }]}
        >
          <QRCode value={qr} size={188} color={colors.label} backgroundColor={colors.card} quietZone={8} />
          <AppText variant="footnote" color="secondary" align="center">
            Escanéalo con la app de tu banco (QR SEPA)
          </AppText>
          <AppText variant="subheadline" tabular color="secondary" align="center">
            {formatMoney(amountCents, currency)} · {name}
          </AppText>
        </View>
      ) : null}
    </View>
  );
}

function MethodRow({ method, payeeName, url }: { method: PaymentMethod; payeeName: string; url: string | null }) {
  const { colors } = useTheme();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const copy = async () => {
    try {
      await Clipboard.setStringAsync(method.copy);
      haptics.selection();
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      haptics.error();
      Alert.alert('No se pudo copiar', 'Selecciona el texto y cópialo a mano.');
    }
  };

  const open = async () => {
    if (!url) return;
    try {
      const supported = await Linking.canOpenURL(url).catch(() => true);
      if (!supported) throw new Error('unsupported');
      await Linking.openURL(url);
    } catch {
      haptics.error();
      Alert.alert('No se pudo abrir', `Copia el dato y pégalo en la app: ${method.label}`);
    }
  };

  const label = METHOD_LABELS[method.kind];

  return (
    <View style={styles.methodRow}>
      <AppText variant="subheadline" color="secondary">
        {label}
      </AppText>
      <AppText selectable numberOfLines={3}>
        {method.label}
      </AppText>
      <View style={styles.methodActions}>
        <Pressable
          onPress={() => void copy()}
          accessibilityRole="button"
          accessibilityLabel={copied ? `${label} de ${payeeName} copiado` : `Copiar ${label.toLowerCase()} de ${payeeName}`}
          hitSlop={8}
          style={({ pressed }) => [styles.action, { opacity: pressed ? 0.5 : 1 }]}
        >
          <Icon
            ios={copied ? 'checkmark' : 'doc.on.doc'}
            android={copied ? 'check' : 'content_copy'}
            size={16}
            color={copied ? colors.positive : colors.tint}
          />
          <AppText variant="subheadline" color={copied ? 'positive' : 'tint'}>
            {copied ? 'Copiado' : 'Copiar'}
          </AppText>
        </Pressable>
        {url ? (
          <Pressable
            onPress={() => void open()}
            accessibilityRole="button"
            accessibilityLabel={`${openLabel(method.kind)} para pagar a ${payeeName}`}
            hitSlop={8}
            style={({ pressed }) => [styles.action, { opacity: pressed ? 0.5 : 1 }]}
          >
            <Icon ios="arrow.up.right" android="open_in_new" size={16} />
            <AppText variant="subheadline" color="tint">
              {openLabel(method.kind)}
            </AppText>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  methodRow: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm + 2,
    gap: 2,
    minHeight: MIN_TOUCH,
  },
  methodActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.lg, marginTop: spacing.xs },
  action: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32 },
  qrCard: {
    marginHorizontal: SCREEN_MARGIN,
    marginTop: spacing.lg,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.lg,
    alignItems: 'center',
    gap: spacing.sm,
  },
  emptyAction: { marginHorizontal: SCREEN_MARGIN, marginTop: spacing.md },
});
