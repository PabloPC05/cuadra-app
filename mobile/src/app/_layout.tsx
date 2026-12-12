// Root navigator: one native stack. Group screens are pushed; creation/editing flows are
// presented modally (iOS page sheets) and quick confirmations as form sheets with detents,
// following the HIG guidance on modality.

import { DarkTheme, DefaultTheme, Stack, ThemeProvider, type Theme as NavTheme } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ActionSheetHost } from '@/components/ui/ActionSheet';
import { StoreProvider, useStore } from '@/lib/store';
import { useTheme } from '@/theme';

/** Deep links opened from cold start (cuadra://g/<id>) still get Home underneath. */
export const unstable_settings = { anchor: 'index' };

function Ready({ children }: { children: ReactNode }) {
  const { ready } = useStore();
  const { colors } = useTheme();
  if (!ready) return <View style={{ flex: 1, backgroundColor: colors.background }} />;
  return <>{children}</>;
}

export default function RootLayout() {
  const { dark, colors } = useTheme();
  const base = dark ? DarkTheme : DefaultTheme;
  const navTheme: NavTheme = {
    ...base,
    colors: {
      ...base.colors,
      primary: colors.tint,
      background: colors.background,
      card: dark ? colors.card : '#F9F9F9',
      text: colors.label,
      border: colors.separator,
    },
  };

  return (
    <SafeAreaProvider>
      <ThemeProvider value={navTheme}>
        <StoreProvider>
          <StatusBar style="auto" />
          <Ready>
            <Stack
              screenOptions={{
                headerTintColor: colors.tint,
                headerTitleStyle: { color: colors.label },
                headerLargeTitleShadowVisible: false,
                headerBackButtonDisplayMode: 'minimal',
                contentStyle: { backgroundColor: colors.background },
              }}
            >
              <Stack.Screen name="index" options={{ title: 'Cuadra', headerLargeTitle: true }} />
              <Stack.Screen name="new-group" options={{ presentation: 'modal', title: 'Nuevo grupo' }} />
              <Stack.Screen
                name="join"
                options={{ presentation: 'formSheet', sheetAllowedDetents: [0.55, 1], sheetGrabberVisible: true, title: 'Unirme a un grupo' }}
              />
              <Stack.Screen name="settings" options={{ presentation: 'modal', title: 'Ajustes' }} />
              <Stack.Screen name="g/[gid]/index" options={{ title: '', headerLargeTitle: true }} />
              <Stack.Screen name="g/[gid]/tx/new" options={{ presentation: 'modal', title: 'Nuevo movimiento' }} />
              <Stack.Screen name="g/[gid]/tx/[tid]" options={{ presentation: 'modal', title: 'Editar movimiento' }} />
              <Stack.Screen name="g/[gid]/settings" options={{ title: 'Ajustes del grupo' }} />
              <Stack.Screen
                name="g/[gid]/settle"
                options={{ presentation: 'formSheet', sheetAllowedDetents: [0.6, 1], sheetGrabberVisible: true, title: 'Saldar deuda' }}
              />
              <Stack.Screen name="scan" options={{ presentation: 'fullScreenModal', title: 'Escanear código', headerShown: false }} />
              <Stack.Screen name="g/[gid]/t/[tid]" options={{ title: 'Movimiento' }} />
              <Stack.Screen name="g/[gid]/activity" options={{ title: 'Actividad' }} />
              <Stack.Screen name="g/[gid]/sharing" options={{ title: 'Compartir y permisos' }} />
              <Stack.Screen name="g/[gid]/members/[mid]" options={{ title: 'Miembro' }} />
              <Stack.Screen name="g/[gid]/categories" options={{ title: 'Categorías' }} />
              <Stack.Screen name="g/[gid]/rates" options={{ title: 'Tipos de cambio' }} />
              <Stack.Screen
                name="g/[gid]/receipt/[aid]"
                options={{ presentation: 'fullScreenModal', title: 'Ticket', headerShown: false }}
              />
              <Stack.Screen name="g/[gid]/tickets" options={{ title: 'Bandeja de tickets' }} />
              <Stack.Screen
                name="g/[gid]/ticket-scan"
                options={{ presentation: 'fullScreenModal', title: 'Escanear ticket', headerShown: false }}
              />
              <Stack.Screen name="g/[gid]/chat" options={{ title: 'Asistente' }} />
              <Stack.Screen
                name="g/[gid]/draft"
                options={{ presentation: 'modal', title: 'Revisar y guardar' }}
              />
            </Stack>
            <ActionSheetHost />
          </Ready>
        </StoreProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
