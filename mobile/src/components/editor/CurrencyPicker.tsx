// Currency list shown when tapping the amount's currency code: the currencies the
// domain knows about, with a checkmark on the current one.

import { PickerSheet } from './PickerSheet';
import { Row, Section } from '@/components/ui';
import { CURRENCIES, type CurrencyCode } from '@/lib/domain';

export interface CurrencyPickerProps {
  visible: boolean;
  value: CurrencyCode;
  onSelect: (code: CurrencyCode) => void;
  onClose: () => void;
}

export function CurrencyPicker({ visible, value, onSelect, onClose }: CurrencyPickerProps) {
  return (
    <PickerSheet visible={visible} title="Moneda" onClose={onClose}>
      <Section footer="El importe y el reparto se guardan en la moneda que elijas. Los saldos del grupo siempre se calculan en su moneda.">
        {CURRENCIES.map((currency) => (
          <Row
            key={currency.code}
            title={currency.code}
            subtitle={currency.name}
            value={currency.symbol}
            checked={currency.code === value}
            onPress={() => {
              onSelect(currency.code);
              onClose();
            }}
            accessibilityLabel={`${currency.code}, ${currency.name}`}
          />
        ))}
      </Section>
    </PickerSheet>
  );
}
