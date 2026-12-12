// Join a group with the link (or the code) someone shared with me, or by scanning its QR.
// Read-only links are accepted too: the server says so in snapshot.access and we explain it
// before opening the group.

import * as Clipboard from 'expo-clipboard';
import { Stack, router } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Alert, View } from 'react-native';

import { AppText, Button, HeaderButton, ScrollScreen, Section, TextField } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { parseGroupLink } from '@/lib/config';
import { haptics } from '@/lib/haptics';
import { useStore } from '@/lib/store';
import { SCREEN_MARGIN, spacing } from '@/theme';

const INVALID = 'Ese enlace no parece de Cuadra. Copia el enlace completo o el código del grupo.';

export default function JoinScreen() {
  const { joinGroup } = useStore();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const gid = useMemo(() => parseGroupLink(text), [text]);
  const typed = text.trim().length > 0;

  const paste = useCallback(async () => {
    try {
      const clip = (await Clipboard.getStringAsync()).trim();
      if (!clip) {
        setError('No hay ningún enlace copiado.');
        haptics.error();
        return;
      }
      setError(parseGroupLink(clip) ? null : INVALID);
      setText(clip);
      haptics.selection();
    } catch {
      setError('No se pudo leer el portapapeles.');
      haptics.error();
    }
  }, []);

  const join = useCallback(async () => {
    if (busy) return;
    if (!gid) {
      setError(INVALID);
      haptics.error();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const snapshot = await joinGroup(gid);
      haptics.success();
      const open = () => {
        if (router.canDismiss()) router.dismiss();
        router.push(`/g/${gid}`);
      };
      if (snapshot.access === 'read') {
        Alert.alert(
          'Te has unido en modo solo lectura',
          'Este enlace solo deja ver los gastos y los saldos. Para apuntar movimientos necesitas el enlace de edición del grupo.',
          [{ text: 'Entendido', onPress: open }],
        );
      } else {
        open();
      }
    } catch (failure) {
      haptics.error();
      const err = failure instanceof ApiError ? failure : new ApiError(String(failure), 0);
      setError(err.status === 404 ? 'No existe ningún grupo con ese enlace.' : err.message);
    } finally {
      setBusy(false);
    }
  }, [busy, gid, joinGroup]);

  const message = error ?? (typed && !gid ? INVALID : null);

  return (
    <>
      <Stack.Screen
        options={{ headerLeft: () => <HeaderButton title="Cancelar" onPress={() => router.back()} disabled={busy} /> }}
      />
      <ScrollScreen>
        <AppText color="secondary" style={{ marginHorizontal: SCREEN_MARGIN + spacing.lg, marginTop: spacing.md }}>
          Pega el enlace que te han pasado o escanea su código QR. También vale solo el código del grupo.
        </AppText>

        <Section
          header="Enlace o código"
          footer="El enlace es la llave: quien lo tenga puede ver y apuntar gastos. Los enlaces de solo lectura dejan mirar sin cambiar nada."
        >
          <TextField
            value={text}
            onChangeText={(value) => {
              setText(value);
              if (error) setError(null);
            }}
            placeholder="cuadra://g/… o el código"
            accessibilityLabel="Enlace o código del grupo"
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            keyboardType="url"
            autoFocus
            returnKeyType="go"
            onSubmitEditing={() => void join()}
            editable={!busy}
          />
        </Section>

        {message ? (
          <AppText
            variant="footnote"
            color="negative"
            accessibilityRole="text"
            style={{ marginHorizontal: SCREEN_MARGIN + spacing.lg, marginTop: spacing.sm }}
          >
            {message}
          </AppText>
        ) : null}

        <View style={{ marginHorizontal: SCREEN_MARGIN, marginTop: spacing.xl, gap: spacing.sm }}>
          <Button
            title="Escanear código QR"
            variant="tinted"
            icon={{ ios: 'qrcode.viewfinder', android: 'qr_code_scanner' }}
            onPress={() => router.push('/scan')}
            disabled={busy}
            accessibilityHint="Abre la cámara para leer el código del grupo"
          />
          <Button
            title="Pegar"
            variant="tinted"
            icon={{ ios: 'doc.on.clipboard', android: 'content_paste' }}
            onPress={() => void paste()}
            disabled={busy}
          />
          <Button title="Unirme" onPress={() => void join()} disabled={!gid} loading={busy} />
        </View>
      </ScrollScreen>
    </>
  );
}
