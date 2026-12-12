// Single-choice list inside a sheet, with checkmarks: used for the group currency and for
// picking which member I am. Rows are the shared `Row` primitive, so they read like Settings.

import { Fragment, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { Row } from '@/components/ui';
import { radius, spacing, useTheme } from '@/theme';

import { Sheet } from './Sheet';

export interface ChoiceOption {
  key: string;
  label: string;
  subtitle?: string;
  leading?: ReactNode;
  selected?: boolean;
}

export interface ChoiceSheetProps {
  visible: boolean;
  title: string;
  message?: string;
  options: ChoiceOption[];
  onSelect: (key: string) => void;
  onClose: () => void;
}

export function ChoiceSheet({ visible, title, message, options, onSelect, onClose }: ChoiceSheetProps) {
  const { colors } = useTheme();
  return (
    <Sheet visible={visible} title={title} message={message} onClose={onClose}>
      <View style={[styles.card, { backgroundColor: colors.cardElevated }]}>
        {options.map((option, index) => (
          <Fragment key={option.key || 'none'}>
            {index > 0 ? (
              <View
                style={[
                  styles.separator,
                  { backgroundColor: colors.separator, marginLeft: option.leading ? 60 : spacing.lg },
                ]}
              />
            ) : null}
            <Row
              title={option.label}
              subtitle={option.subtitle}
              leading={option.leading}
              checked={option.selected}
              onPress={() => onSelect(option.key)}
              accessibilityLabel={option.subtitle ? `${option.label}, ${option.subtitle}` : option.label}
              accessibilityHint={option.selected ? 'Ya está elegido' : undefined}
            />
          </Fragment>
        ))}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.md, overflow: 'hidden' },
  separator: { height: StyleSheet.hairlineWidth },
});
