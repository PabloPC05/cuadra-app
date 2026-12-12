// Shared UI kit for Cuadra, modelled on iOS (HIG) conventions: inset grouped lists,
// Dynamic Type text styles, SF Symbols (Material Symbols on Android/web), 44 pt targets.
// Import from '@/components/ui'. Add new shared primitives here, screen-specific
// components next to their screen under src/components/<area>/.

import { SymbolView, type AndroidSymbol, type SFSymbol } from 'expo-symbols';
import { Children, Fragment, isValidElement, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ScrollViewProps,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import { Image } from 'expo-image';

import { formatMoney, type Cents, type Member } from '@/lib/domain';
import { useStore } from '@/lib/store';
import { MIN_TOUCH, radius, SCREEN_MARGIN, spacing, tabularNums, typography, useTheme, type Palette, type TextVariant } from '@/theme';

// ---------------------------------------------------------------------------- Text

export type TextColor = 'label' | 'secondary' | 'tertiary' | 'tint' | 'positive' | 'negative' | 'onTint' | 'warning';

function colorOf(colors: Palette, color: TextColor): string {
  switch (color) {
    case 'secondary': return colors.secondaryLabel;
    case 'tertiary': return colors.tertiaryLabel;
    case 'tint': return colors.tint;
    case 'positive': return colors.positive;
    case 'negative': return colors.negative;
    case 'onTint': return colors.onTint;
    case 'warning': return colors.warning;
    default: return colors.label;
  }
}

export interface AppTextProps {
  children?: ReactNode;
  variant?: TextVariant;
  color?: TextColor;
  weight?: TextStyle['fontWeight'];
  align?: TextStyle['textAlign'];
  /** Monospaced digits, for amounts. */
  tabular?: boolean;
  numberOfLines?: number;
  style?: StyleProp<TextStyle>;
  accessibilityRole?: 'header' | 'text' | 'link';
  selectable?: boolean;
}

export function AppText({ children, variant = 'body', color = 'label', weight, align, tabular, numberOfLines, style, accessibilityRole, selectable }: AppTextProps) {
  const { colors } = useTheme();
  return (
    <Text
      numberOfLines={numberOfLines}
      accessibilityRole={accessibilityRole}
      selectable={selectable}
      style={[typography[variant], { color: colorOf(colors, color) }, weight ? { fontWeight: weight } : null, align ? { textAlign: align } : null, tabular ? tabularNums : null, style]}
    >
      {children}
    </Text>
  );
}

// ---------------------------------------------------------------------------- Icon

export interface IconProps {
  /** SF Symbol name (iOS). */
  ios: SFSymbol;
  /** Material Symbol name (Android and web). */
  android: AndroidSymbol;
  size?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
}

export function Icon({ ios, android, size = 22, color, style }: IconProps) {
  const { colors } = useTheme();
  return (
    <SymbolView
      name={{ ios, android, web: android }}
      size={size}
      tintColor={color ?? colors.tint}
      style={[{ width: size, height: size }, style]}
      accessibilityElementsHidden
      importantForAccessibility="no"
    />
  );
}

// ---------------------------------------------------------------------------- Screen

/** Scrollable screen body with the grouped background; works with large titles on iOS. */
export function ScrollScreen({ children, contentContainerStyle, ...rest }: ScrollViewProps & { children?: ReactNode }) {
  const { colors } = useTheme();
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={[{ paddingBottom: spacing.xxl * 2, paddingTop: spacing.sm }, contentContainerStyle]}
      {...rest}
    >
      {children}
    </ScrollView>
  );
}

// ---------------------------------------------------------------------------- Section / Row

export interface SectionProps {
  header?: string;
  footer?: string;
  children?: ReactNode;
  /** Left inset of separators (default 16; use 60 when rows have a leading avatar/icon). */
  separatorInset?: number;
  style?: StyleProp<ViewStyle>;
}

/** iOS inset grouped section: uppercase-free header, rounded card, hairline separators. */
export function Section({ header, footer, children, separatorInset = 16, style }: SectionProps) {
  const { colors } = useTheme();
  const items = Children.toArray(children).filter((c) => isValidElement(c));
  return (
    <View style={[styles.section, style]}>
      {header ? (
        <AppText variant="footnote" color="secondary" style={styles.sectionHeader} accessibilityRole="header">
          {header}
        </AppText>
      ) : null}
      {items.length > 0 ? (
        <View style={[styles.card, { backgroundColor: colors.card }]}>
          {items.map((child, i) => (
            <Fragment key={i}>
              {i > 0 ? <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.separator, marginLeft: separatorInset }} /> : null}
              {child}
            </Fragment>
          ))}
        </View>
      ) : null}
      {footer ? (
        <AppText variant="footnote" color="secondary" style={styles.sectionFooter}>
          {footer}
        </AppText>
      ) : null}
    </View>
  );
}

export interface RowProps {
  title: string;
  subtitle?: string;
  /** Leading view: Avatar, Icon, emoji text... */
  leading?: ReactNode;
  /** Trailing value text (secondary color) or custom node. */
  value?: ReactNode;
  chevron?: boolean;
  /** Shows a checkmark (selection lists). */
  checked?: boolean;
  destructive?: boolean;
  /** Title in tint color (action rows like "Añadir miembro"). */
  action?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}

export function Row({ title, subtitle, leading, value, chevron, checked, destructive, action, disabled, onPress, onLongPress, accessibilityLabel, accessibilityHint }: RowProps) {
  const { colors } = useTheme();
  const titleColor: TextColor = destructive ? 'negative' : action ? 'tint' : 'label';
  const content = (
    <View style={[styles.row, disabled ? { opacity: 0.4 } : null]}>
      {leading ? <View style={styles.rowLeading}>{leading}</View> : null}
      <View style={styles.rowText}>
        <AppText color={titleColor} numberOfLines={2}>{title}</AppText>
        {subtitle ? <AppText variant="subheadline" color="secondary" numberOfLines={2}>{subtitle}</AppText> : null}
      </View>
      {typeof value === 'string' ? (
        <AppText color="secondary" tabular numberOfLines={1} style={styles.rowValue}>{value}</AppText>
      ) : value ? (
        <View style={styles.rowValue}>{value}</View>
      ) : null}
      {checked ? <Icon ios="checkmark" android="check" size={18} /> : null}
      {chevron ? <Icon ios="chevron.right" android="chevron_right" size={14} color={colors.tertiaryLabel} /> : null}
    </View>
  );
  if (!onPress && !onLongPress) return content;
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? (subtitle ? `${title}, ${subtitle}` : title)}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled, selected: checked }}
      android_ripple={{ color: colors.fill }}
      style={({ pressed }) => (pressed && Platform.OS !== 'android' ? { backgroundColor: colors.fill } : null)}
    >
      {content}
    </Pressable>
  );
}

// ---------------------------------------------------------------------------- Button

export interface ButtonProps {
  title: string;
  onPress?: () => void;
  /** filled = primary action; tinted = secondary; plain = text only; destructive = red filled. */
  variant?: 'filled' | 'tinted' | 'plain' | 'destructive';
  size?: 'large' | 'medium' | 'small';
  icon?: Pick<IconProps, 'ios' | 'android'>;
  disabled?: boolean;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityHint?: string;
}

export function Button({ title, onPress, variant = 'filled', size = 'large', icon, disabled, loading, style, accessibilityHint }: ButtonProps) {
  const { colors } = useTheme();
  const bg = variant === 'filled' ? colors.tint : variant === 'destructive' ? colors.negative : variant === 'tinted' ? colors.tintSoft : 'transparent';
  const fg = variant === 'filled' ? colors.onTint : variant === 'destructive' ? '#FFFFFF' : colors.tint;
  const height = size === 'large' ? 50 : size === 'medium' ? MIN_TOUCH : 34;
  const textVariant: TextVariant = size === 'small' ? 'subheadline' : 'headline';
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!(disabled || loading), busy: !!loading }}
      hitSlop={size === 'small' ? 6 : 0}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, minHeight: height, paddingHorizontal: size === 'small' ? 12 : 20, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <View style={styles.buttonInner}>
          {icon ? <Icon {...icon} size={size === 'small' ? 15 : 18} color={fg} /> : null}
          <Text style={[typography[textVariant], { color: fg }]} numberOfLines={1}>{title}</Text>
        </View>
      )}
    </Pressable>
  );
}

/** Text button for navigation bars (headerRight/headerLeft). */
export function HeaderButton({ title, onPress, bold, disabled, icon }: { title: string; onPress: () => void; bold?: boolean; disabled?: boolean; icon?: Pick<IconProps, 'ios' | 'android'> }) {
  const { colors } = useTheme();
  return (
    <Pressable onPress={onPress} disabled={disabled} hitSlop={10} accessibilityRole="button" accessibilityLabel={title} style={({ pressed }) => ({ opacity: disabled ? 0.35 : pressed ? 0.5 : 1, paddingHorizontal: 4, minHeight: MIN_TOUCH, justifyContent: 'center' })}>
      {icon ? <Icon {...icon} size={22} /> : <Text style={[typography.body, { color: colors.tint, fontWeight: bold ? '600' : '400' }]}>{title}</Text>}
    </Pressable>
  );
}

// ---------------------------------------------------------------------------- TextField

export interface TextFieldProps extends TextInputProps {
  /** Optional leading label shown inside the row (like iOS Settings). */
  label?: string;
}

/** Text input styled as a list row; put it inside a <Section>. */
export function TextField({ label, style, ...rest }: TextFieldProps) {
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      {label ? <AppText style={{ minWidth: 90 }}>{label}</AppText> : null}
      <TextInput
        placeholderTextColor={colors.tertiaryLabel}
        selectionColor={colors.tint}
        accessibilityLabel={rest.accessibilityLabel ?? label ?? rest.placeholder}
        style={[typography.body, { flex: 1, color: colors.label, paddingVertical: 0, minHeight: 24 }, style]}
        {...rest}
      />
    </View>
  );
}

// ---------------------------------------------------------------------------- Avatar

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0][0] ?? '';
  const second = parts.length > 1 ? parts[parts.length - 1][0] ?? '' : parts[0][1] ?? '';
  return (first + second).toUpperCase();
}

/** Member avatar: their photo when they have one (any group I know), else colour + initials. */
export function Avatar({ member, size = 36 }: { member: Pick<Member, 'name' | 'color' | 'archived'> & { photo?: string | null }; size?: number }) {
  const { photoUrl } = useStore();
  const [failed, setFailed] = useState(false);
  const uri = member.photo && !failed ? photoUrl(member.photo) : null;
  if (uri) {
    return (
      <View
        accessibilityElementsHidden
        importantForAccessibility="no"
        style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden', backgroundColor: member.color, opacity: member.archived ? 0.45 : 1 }}
      >
        <Image source={{ uri }} style={{ width: size, height: size }} contentFit="cover" onError={() => setFailed(true)} transition={150} />
      </View>
    );
  }
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: member.color, alignItems: 'center', justifyContent: 'center', opacity: member.archived ? 0.45 : 1 }}
    >
      <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: size * 0.4 }} allowFontScaling={false}>
        {initials(member.name)}
      </Text>
    </View>
  );
}

// ---------------------------------------------------------------------------- Money

export interface MoneyTextProps extends Omit<AppTextProps, 'children' | 'color'> {
  cents: Cents;
  currency: string;
  /** Prefix "+" on positive amounts. */
  signed?: boolean;
  /** Green when > 0, red when < 0, secondary when 0. */
  colorBySign?: boolean;
  color?: TextColor;
}

export function MoneyText({ cents, currency, signed, colorBySign, color, ...rest }: MoneyTextProps) {
  const c: TextColor = colorBySign ? (cents > 0 ? 'positive' : cents < 0 ? 'negative' : 'secondary') : color ?? 'label';
  return (
    <AppText tabular color={c} {...rest}>
      {formatMoney(cents, currency, { signed })}
    </AppText>
  );
}

// ---------------------------------------------------------------------------- Empty state & banner

export function EmptyState({ emoji, title, message, action }: { emoji: string; title: string; message?: string; action?: ReactNode }) {
  return (
    <View style={styles.empty}>
      <Text style={{ fontSize: 56 }} accessibilityElementsHidden importantForAccessibility="no">{emoji}</Text>
      <AppText variant="title3" align="center">{title}</AppText>
      {message ? <AppText color="secondary" align="center">{message}</AppText> : null}
      {action ? <View style={{ marginTop: spacing.md, alignSelf: 'stretch' }}>{action}</View> : null}
    </View>
  );
}

export function Banner({ tone = 'warning', icon, text }: { tone?: 'warning' | 'info'; icon?: Pick<IconProps, 'ios' | 'android'>; text: string }) {
  const { colors } = useTheme();
  const fg = tone === 'warning' ? colors.warning : colors.tint;
  return (
    <View accessibilityRole="alert" style={[styles.banner, { backgroundColor: colors.card }]}>
      {icon ? <Icon {...icon} size={18} color={fg} /> : null}
      <AppText variant="subheadline" style={{ flex: 1, color: fg }}>{text}</AppText>
    </View>
  );
}

/** Small pill (categories, filters). */
export function Chip({ label, selected, onPress, accessibilityLabel }: { label: string; selected?: boolean; onPress?: () => void; accessibilityLabel?: string }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: !!selected }}
      hitSlop={{ top: 6, bottom: 6, left: 3, right: 3 }}
      style={({ pressed }) => [styles.chip, { backgroundColor: selected ? colors.tint : colors.card, borderColor: selected ? colors.tint : colors.separator, opacity: pressed ? 0.7 : 1 }]}
    >
      <Text style={[typography.subheadline, { color: selected ? colors.onTint : colors.label }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  section: { marginHorizontal: SCREEN_MARGIN, marginTop: spacing.xl },
  sectionHeader: { marginHorizontal: spacing.lg, marginBottom: 6 },
  sectionFooter: { marginHorizontal: spacing.lg, marginTop: 6 },
  card: { borderRadius: radius.md, overflow: 'hidden' },
  row: { minHeight: MIN_TOUCH, paddingHorizontal: spacing.lg, paddingVertical: 11, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  rowLeading: { alignItems: 'center', justifyContent: 'center' },
  rowText: { flex: 1, gap: 2 },
  rowValue: { maxWidth: '50%', alignItems: 'flex-end' },
  button: { borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  buttonInner: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  empty: { alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.xxl, paddingVertical: spacing.xxl * 1.5 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginHorizontal: SCREEN_MARGIN, marginTop: spacing.md, padding: spacing.md, borderRadius: radius.md },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill, borderWidth: StyleSheet.hairlineWidth, minHeight: 34, justifyContent: 'center' },
});
