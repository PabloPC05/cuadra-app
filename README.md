# Cuadra

App móvil para **iPhone y Android** (React Native con Expo) para repartir gastos entre amigos, al
estilo de Settle Up o Tricount, con todas sus funciones —también las Premium— gratis, y con un
**servidor MCP** para usarla desde Claude o cualquier otro agente de IA.

Lista completa de funcionalidades: [FEATURES.md](FEATURES.md). Especificación: [SPEC.md](SPEC.md).

## Lo principal

- Grupos sin cuentas, con enlaces y QR de **administrador**, **edición** y **solo lectura**.
- Gastos, ingresos y pagos; varios pagadores; reparto igual, por partes, importes, % o **por artículos**
  (con impuestos y propina); calculadora en el importe; «cuenta como» por persona.
- **Tickets** con fotos, gastos **periódicos** y **programados**, **multimoneda** con cambio del día
  (o histórico, o fijo para el grupo), categorías propias y autocategorizar.
- Círculos de **«le toca pagar a…»**, deudas simplificadas o directas, **saldar todo**, datos de pago
  (IBAN con **QR SEPA**, Bizum, PayPal, Revolut, Lightning) y **recordatorios**.
- **Actividad**, **notificaciones push**, búsqueda por importe y filtros, **estadísticas** con gráficas,
  exportar a **CSV y Excel**, importar saldos (y CSV de Splitwise desde el MCP), «empezar un grupo similar».
- Funciona **sin conexión**: los cambios se guardan en cola y se envían al volver.
- Diseño según las Human Interface Guidelines de Apple: navegación nativa, listas agrupadas, SF Symbols,
  modo oscuro, Dynamic Type, VoiceOver/TalkBack, objetivos de 44 pt y hápticos.

## Piezas

| Carpeta | Qué es |
|---|---|
| `mobile/` | App React Native (Expo SDK 58, Expo Router). Convenciones en `mobile/AGENTS.md`. |
| `server/` | API REST con `node:http` y `node:sqlite` (sin dependencias), notificaciones Expo, tipos de cambio (BCE), Excel. |
| `mcp/` | Servidor MCP con 40 herramientas, por stdio y por HTTP. Guía de conexión: [mcp/README.md](mcp/README.md). |
| `core/` | La lógica sin SDK que comparten el MCP y la CLI: cliente HTTP, registro de grupos, nombres, importes, textos y operaciones. |
| `cli/` | `cuadra`, una CLI sin dependencias para agentes y terminal: [cli/README.md](cli/README.md). |
| `shared/` | Tipos, contrato HTTP y lógica pura (repartos, saldos, deudas, periódicos, pagos), común a todo. |

## Uso

Requiere Node 24.

```bash
npm install
npm start          # API en http://localhost:8787 (npm run dev: con recarga)
npm test           # tests de dominio, API, MCP y CLI
npm run typecheck  # servidor, MCP y app
```

App móvil:

```bash
cd mobile && npm install
npx expo start     # escanea el QR con Expo Go en la misma red (usa la API del ordenador, puerto 8787)
npx eas-cli@latest build --platform ios|android   # compilación para las tiendas
```

Las notificaciones push y la cámara completa necesitan una compilación propia con EAS (no Expo Go).
Para producción, define `EXPO_PUBLIC_API_URL` o cambia el servidor en Ajustes dentro de la app.

## CLI para agentes y terminal

El mismo motor que el MCP, sin SDK y sin dependencias: una línea por cosa, `--json` para
`jq`, `--simular` para ver la petición sin mandarla y `--si` para lo que no se puede
deshacer. Guía completa: [cli/README.md](cli/README.md).

```bash
npm run cuadra -- grupos          # o ./bin/cuadra grupos
CUADRA_TOKEN=... cuadra ver piso  # la clave del servidor, solo en la cabecera
cuadra gasto piso 45,20 Cena --pago Ana
cuadra tickets piso
```

## MCP para Claude y otros agentes

Local (stdio):

```bash
claude mcp add cuadra -e CUADRA_URL=http://localhost:8787 -- node /ruta/a/cuadra/mcp/index.ts
```

Remoto (HTTP en el propio servidor, en `/mcp`, protegido con token):

```bash
CUADRA_MCP_TOKEN=un-secreto-largo npm start
claude mcp add --transport http cuadra https://tu-servidor/mcp --header "Authorization: Bearer un-secreto-largo"
```

Configuraciones para Claude Desktop, claude.ai, Codex, Cursor, Gemini CLI y OpenCode en
[mcp/README.md](mcp/README.md).

## Variables del servidor

`PORT` (8787), `DATA_DIR` (`./data`), `CUADRA_TOKEN` (clave personal: manda en todos los
grupos; la usan el MCP y la CLI), `CUADRA_MCP_TOKEN` (activa `/mcp`), `CUADRA_MCP_REGISTRY`,
`TRUST_PROXY=1` detrás de un proxy inverso, `CUADRA_PUSH=off` para no enviar notificaciones.
