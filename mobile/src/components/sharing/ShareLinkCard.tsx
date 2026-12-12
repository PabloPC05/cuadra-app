// One share link, ready to hand over: large QR of the app deep link, the code in monospace
// (to paste in «Unirme a un grupo») and the Share / Copy buttons. The QR is always black on
// white, whatever the theme, so cameras can read it in dark mode too.

import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useState } from 'react';
import { AccessibilityInfo, Alert, Platform, Share, StyleSheet, View, useWindowDimensions } from 'react-native';
import QRCode from 'react-native-qrcode-svg';

import { AppText, Button } from '@/components/ui';
import { appLink, shareMessage } from '@/lib/config';
import { haptics } from '@/lib/haptics';
import { radius, spacing, useTheme } from '@/theme';

export interface ShareLinkCardProps {
  groupName: string;
  /** The token this card hands out (edit, read or owner token). */
  token: string;
  /** What people who use this link can do. */
  footer: string;
}

export function ShareLinkCard({ groupName, token, footer }: ShareLinkCardProps) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const qrSize = Math.max(140, Math.min(240, width - 160));

  const share = useCallback(async () => {
    try {
      const result = await Share.share({ message: shareMessage(groupName, token), title: groupName }, {
        dialogTitle: 'Compartir el enlace',
      });
      if (result.action === Share.sharedAction) haptics.success();
    } catch {
      haptics.error();
      Alert.alert('No se pudo compartir', 'Prueba a copiar el enlace.');
    }
  }, [groupName, token]);

  const copy = useCallback(async () => {
    try {
      await Clipboard.setStringAsync(shareMessage(groupName, token));
      haptics.success();
      setCopied(true);
      AccessibilityInfo.announceForAccessibility('Enlace copiado');
    } catch {
      haptics.error();
      Alert.alert('No se pudo copiar', 'Prueba a compartir el enlace.');
    }
  }, [groupName, token]);

  return (
    <View style={styles.wrap}>
      <View
        style={[styles.qrCard, { borderColor: colors.separator }]}
        accessible
        accessibilityRole="image"
        accessibilityLabel="Código QR del enlace del grupo"
        accessibilityHint="Se puede escanear desde Cuadra con la cámara"
      >
        <QRCode value={appLink(token)} size={qrSize} color="#000000" backgroundColor="#FFFFFF" ecl="M" />
      </View>
      <AppText variant="footnote" color="secondary" align="center" selectable style={styles.code}>
        {token}
      </AppText>
      <View style={styles.buttons}>
        <Button
          title="Compartir"
          variant="filled"
          icon={{ ios: 'square.and.arrow.up', android: 'share' }}
          onPress={() => void share()}
          style={{ flex: 1 }}
        />
        <Button
          title={copied ? 'Copiado' : 'Copiar'}
          variant="tinted"
          icon={{ ios: copied ? 'checkmark' : 'doc.on.doc', android: copied ? 'check' : 'content_copy' }}
          onPress={() => void copy()}
          style={{ flex: 1 }}
        />
      </View>
      <AppText variant="footnote" color="secondary" align="center" style={styles.footer}>
        {footer}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: spacing.md, alignSelf: 'stretch' },
  qrCard: {
    backgroundColor: '#FFFFFF',
    padding: spacing.lg,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  code: {
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
    letterSpacing: 0.5,
    paddingHorizontal: spacing.lg,
  },
  buttons: { flexDirection: 'row', gap: spacing.md, alignSelf: 'stretch', paddingHorizontal: spacing.xl },
  footer: { paddingHorizontal: spacing.xl },
});
