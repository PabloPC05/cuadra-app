# Cuadra — especificación

Cuadra es una **app móvil para iPhone y Android** (React Native con Expo) para repartir gastos
entre amigos (viajes, pisos compartidos, cenas), del estilo de Settle Up o Tricount, con nombre e
identidad visual propios (no copiar marcas, logos ni textos de esas apps). Interfaz en **español**,
siguiendo las Human Interface Guidelines de Apple (y convenciones equivalentes en Android).

Sin cuentas de usuario: cada grupo tiene un id secreto (el «código») que sirve de enlace para
compartir (`cuadra://g/<código>`). Quien lo tiene ve y edita el grupo. Cada dispositivo recuerda sus
grupos y quién es en cada uno.

## Arquitectura

| Carpeta | Qué | Corre con |
|---|---|---|
| `mobile/` | App React Native (Expo SDK 58, Expo Router). Convenciones en `mobile/AGENTS.md` | `npx expo start` / EAS Build |
| `shared/` | Tipos (`types.ts`), contrato HTTP (`api.ts`) y lógica pura (`domain.ts`) | Node y Metro |
| `server/` | API REST + SSE con `node:http` y `node:sqlite` (sin frameworks) | `node server/index.ts` (Node 24) |
| `mcp/` | Servidor MCP (stdio) sobre la API, para agentes de IA | `node mcp/index.ts` |

Reglas de TypeScript en `shared/`, `server/` y `mcp/` (tsconfig de la raíz):
- Solo sintaxis borrable (`erasableSyntaxOnly`): nada de `enum`, `namespace` ni parameter properties.
- `verbatimModuleSyntax`: los tipos se importan con `import type`.
- Las importaciones relativas llevan extensión `.ts`.
- Dinero siempre en enteros de unidades menores (céntimos). Nunca floats para sumar dinero.

## Modelo

Ver `shared/types.ts`. Grupo → miembros + transacciones. Tres tipos de transacción:
- **Gasto** (`expense`): pagado por uno o varios, repartido entre varios (iguales, importes exactos, partes o porcentajes).
- **Pago** (`transfer`): A le da dinero a B para saldar deudas.
- **Ingreso** (`income`): dinero que entra (un reembolso) y se reparte; efecto contrario a un gasto.

Multimoneda: el grupo tiene una moneda principal; cada transacción puede ir en otra con un tipo
de cambio manual (`rate`). Los saldos se calculan siempre en la moneda del grupo.

## API

Ver `shared/api.ts` (rutas, cuerpos y respuestas). Cada escritura sube `group.version`; la app
refresca el grupo abierto cada 5 s y al volver a primer plano.

## Servidor

- `createApp({ dataDir, staticDir? })` en `server/app.ts`; `server/index.ts` lo arranca en `PORT`
  (8787) con `DATA_DIR` (`./data`). Solo API (con `STATIC_DIR` podría servir archivos).
- SQLite en `<dataDir>/cuadra.db`, WAL, transacciones SQL para escrituras compuestas.
- Valida con `validateTransaction` de `shared/domain.ts`. Cuerpo máximo 100 KB; límite de 30 grupos
  nuevos por hora e IP (`TRUST_PROXY=1` detrás de un proxy inverso).

## App móvil (rutas de Expo Router en `mobile/src/app/`)

1. **Inicio** (`index`): mis grupos con mi saldo en cada uno, total por moneda, «+» para crear o
   unirse, ajustes de la app, deslizar para refrescar, pulsación larga para compartir o quitar.
2. **Nuevo grupo** (`new-group`, modal): nombre, emoji, moneda, miembros (el primero soy yo).
3. **Unirme** (`join`, hoja): pegar enlace o código.
4. **Ajustes de la app** (`settings`, modal): servidor (URL, probar conexión), acerca de.
5. **Grupo** (`g/[gid]`): saldo propio destacado, «¿Quién eres?», pestañas Movimientos (por día,
   buscador), Saldos (barras y «Cómo saldar cuentas») y Estadísticas; botón «Añadir gasto».
   Abrir `cuadra://g/<código>` de un grupo desconocido lo añade a mis grupos.
6. **Saldar** (`g/[gid]/settle`, hoja): confirma un pago sugerido con importe editable.
7. **Editor** (`g/[gid]/tx/new`, `g/[gid]/tx/[tid]`, modal): Gasto / Ingreso / Pago, importe y
   moneda con tipo de cambio, concepto, categoría, fecha, pagadores (uno o varios), reparto con vista
   previa en vivo, nota; eliminar en edición.
8. **Ajustes del grupo** (`g/[gid]/settings`): nombre, icono, moneda (sin movimientos), miembros
   (añadir, renombrar, archivar, eliminar), «Soy…», compartir y copiar enlace, exportar CSV,
   quitar del dispositivo, eliminar para todos.

Comportamiento: caché local del último estado (lectura sin conexión con aviso), hápticos en
acciones, modo claro/oscuro, Dynamic Type, VoiceOver/TalkBack, objetivos táctiles de 44 pt.
