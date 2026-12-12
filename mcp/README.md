# Cuadra MCP

Servidor [MCP](https://modelcontextprotocol.io) que deja a cualquier agente (Claude Code,
Claude Desktop, Codex, Cursor, Gemini CLI, OpenCode, claude.ai) gestionar tus grupos de
Cuadra por conversación: «apunta que Ana pagó 45,20 € de la cena entre Ana, Luis y Marta»,
«¿quién paga a quién en el viaje a Cádiz?», «pásame este ticket con sus líneas», «importa
el CSV de Splitwise del piso».

Es una capa fina sobre la API de Cuadra: no guarda datos propios, solo la lista de grupos
conocidos en este dispositivo (`~/.config/cuadra-mcp/groups.json`). Toda la lógica —el
cliente HTTP, el registro, la resolución de nombres, los importes, los textos y las
operaciones— vive en `core/`, la misma que usa la CLI [`cuadra`](../cli/README.md): aquí
solo están las descripciones de las herramientas y el traslado de la respuesta.

Dos transportes:

| Transporte | Para quién | Arranque |
|---|---|---|
| **stdio** | Claude Code, Claude Desktop, Codex, Cursor, Gemini CLI, OpenCode en tu máquina | el cliente lanza `node mcp/index.ts` |
| **HTTP** (Streamable HTTP, sin estado) | un agente remoto, un VPS, claude.ai como conector | `node mcp/http.ts` junto a la API |

## 1. La API primero

El MCP habla con la API de Cuadra por HTTP (por defecto `http://localhost:8787`):

```bash
npm run dev     # API (y recarga en caliente)
npm start       # solo la API
```

Comprobación: `curl http://localhost:8787/api/health` → `{"ok":true}`.

## 2. Variables de entorno

| Variable | Por defecto | Qué hace |
|---|---|---|
| `CUADRA_URL` | `http://localhost:8787` | URL base de la API. |
| `CUADRA_TOKEN` | — | «SERVER KEY» de la API: con ella el MCP manda en **todos** los grupos. Solo viaja en `Authorization: Bearer`; nunca en una URL ni en un resultado. |
| `CUADRA_MCP_REGISTRY` | `~/.config/cuadra-mcp/groups.json` | JSON `[{id, name, me?, seenTickets?, seenChat?}]`: grupos conocidos, quién eres en cada uno y lo ya anunciado. Se actualiza al crear, unir o leer un grupo y olvida los que dan 404. |
| `CUADRA_MCP_TOKEN` | — (obligatorio en HTTP) | Secreto compartido; el cliente lo manda como `Authorization: Bearer <token>`. |
| `CUADRA_MCP_PORT` | `8788` | Puerto del MCP por HTTP. |
| `CUADRA_WATCH_SECONDS` | `30` | Cada cuánto mira el buzón de tickets y el chat para avisar en Claude Code (stdio). `0` lo desactiva. |
| `CUADRA_CHAT_ALL` | `0` | `1` = anuncia el chat de **todas** las conversaciones, no solo las de quien eres en cada grupo. |

Los grupos de Cuadra no tienen cuentas: **el id es el enlace**. Guárdalo como un secreto.
Hay tres niveles: enlace de administrador (borra/restaura el grupo, simplificación,
recordatorios, rotar enlaces), de edición (movimientos y personas) y de solo lectura.

### La clave del servidor (`CUADRA_TOKEN`)

Cuando la API arranca con `CUADRA_TOKEN` (o `CUADRA_TOKEN_FILE`) define además una clave
personal: una petición con `Authorization: Bearer <clave>` es administradora de **todos**
los grupos (`shared/api.ts`, «SERVER KEY»). El MCP la usa igual que la CLI:

```bash
CUADRA_TOKEN=un-secreto-largo node mcp/index.ts     # stdio
CUADRA_TOKEN=un-secreto-largo node mcp/http.ts      # HTTP remoto
```

Con la clave puesta:

- `list_groups` llama a `GET /api/groups` y enseña todos los grupos del servidor, también
  los que este dispositivo no había visto nunca;
- un grupo se puede nombrar por su nombre, su id **interno** o su enlace, y las respuestas
  llevan los tres tokens;
- la clave va **solo** en la cabecera `Authorization`: nunca en la URL, ni en el cuerpo, ni
  en un resultado, así que un terminal que enmascare una credencial puede alcanzar todos
  los grupos sin que el token de cada uno aparezca por ninguna parte.

Sin la clave, todo funciona como siempre con los tokens de grupo del registro. Una clave
equivocada es un 401 de la API (y la API limita los intentos por IP).

## 3. stdio: `/ruta/a/cuadra/mcp/index.ts`

Sustituye `/ruta/a/cuadra` por la ruta absoluta de este repositorio.

Prueba a mano (JSON-RPC por stdin/stdout; los mensajes van por stderr):

```bash
CUADRA_URL=http://localhost:8787 node /ruta/a/cuadra/mcp/index.ts
```

### Claude Code

```bash
claude mcp add cuadra \
  -e CUADRA_URL=http://localhost:8787 \
  -- node /ruta/a/cuadra/mcp/index.ts
```

Para tenerlo en todos los proyectos añade `--scope user`; comprueba con `claude mcp list`.

### Claude Desktop

En `claude_desktop_config.json` (Linux `~/.config/Claude/`, macOS
`~/Library/Application Support/Claude/`, Windows `%APPDATA%\Claude\`):

```json
{
  "mcpServers": {
    "cuadra": {
      "command": "node",
      "args": ["/ruta/a/cuadra/mcp/index.ts"],
      "env": {
        "CUADRA_URL": "http://localhost:8787",
        "CUADRA_MCP_REGISTRY": "/home/tu-usuario/.config/cuadra-mcp/groups.json"
      }
    }
  }
}
```

Reinicia Claude Desktop después de editarlo.

### Codex CLI

`~/.codex/config.toml`:

```toml
[mcp_servers.cuadra]
command = "node"
args = ["/ruta/a/cuadra/mcp/index.ts"]

[mcp_servers.cuadra.env]
CUADRA_URL = "http://localhost:8787"
```

### Cursor

`.cursor/mcp.json` en el proyecto (o `~/.cursor/mcp.json` global):

```json
{
  "mcpServers": {
    "cuadra": {
      "command": "node",
      "args": ["/ruta/a/cuadra/mcp/index.ts"],
      "env": { "CUADRA_URL": "http://localhost:8787" }
    }
  }
}
```

### Gemini CLI

`settings.json` (`~/.gemini/settings.json`):

```json
{
  "mcpServers": {
    "cuadra": {
      "command": "node",
      "args": ["/ruta/a/cuadra/mcp/index.ts"],
      "env": { "CUADRA_URL": "http://localhost:8787" }
    }
  }
}
```

### OpenCode

`opencode.json` en la raíz del proyecto:

```json
{
  "mcp": {
    "cuadra": {
      "type": "local",
      "command": ["node", "/ruta/a/cuadra/mcp/index.ts"],
      "enabled": true,
      "environment": { "CUADRA_URL": "http://localhost:8787" }
    }
  }
}
```

## 4. HTTP: `node mcp/http.ts`

Pensado para tenerlo al lado de la API y usarlo desde cualquier sitio. Es **sin estado**:
cada `POST` crea su propio servidor MCP, responde y se cierra. Solo `POST` (un `GET` o un
`DELETE` contestan 405); sin token, 401.

```bash
CUADRA_URL=http://localhost:8787 \
CUADRA_MCP_TOKEN=un-secreto-largo \
CUADRA_MCP_PORT=8788 \
node /ruta/a/cuadra/mcp/http.ts
```

El endpoint es `http://localhost:8788/mcp`. Ponlo detrás de HTTPS (Caddy, nginx, Tailscale)
antes de exponerlo: el token viaja en la cabecera.

### Claude Code (remoto)

```bash
claude mcp add --transport http cuadra https://cuadra.example.com/mcp \
  --header "Authorization: Bearer un-secreto-largo"
```

### claude.ai (conector personalizado)

Settings → Connectors → *Add custom connector*:

- **Remote MCP server URL**: `https://cuadra.example.com/mcp`
- **Authentication**: cabecera `Authorization: Bearer un-secreto-largo` (o el OAuth que
  pongas delante).

### Montarlo dentro de la API

`createMcpHttpHandler` está pensado para reutilizarse; desde `server/app.ts` (u otro
`node:http`):

```ts
import { createMcpHttpHandler } from '../mcp/http.ts';

const mcp = createMcpHttpHandler({
  baseUrl: 'http://localhost:8787',
  registryFile: '/var/lib/cuadra/mcp-groups.json',
  token: process.env.CUADRA_MCP_TOKEN ?? '',
});

if (url.pathname === '/mcp') return mcp(req, res);
```

Sin token, `createMcpHttpHandler` lanza al construirse, así que un despliegue mal
configurado no arranca nunca en abierto.

## 5. Herramientas

Las descripciones van en inglés (las lee el modelo) y los resultados en español.
Casi todas aceptan `as_member` para firmar el cambio; `set_me` lo fija una vez por grupo.

| Herramienta | Para qué |
|---|---|
| `list_groups` | Grupos conocidos con nº de miembros y total gastado. |
| `create_group` | Crear grupo (`name`, `currency`, `members`, `emoji`). |
| `join_group` | Recordar un grupo a partir de su enlace o id. |
| `set_me` | «Yo soy Ana en este grupo» (firma los cambios en la actividad). |
| `get_group` | Saldos, **quién paga ahora**, pagos sugeridos (con o sin simplificación), programados, periodicidad, ajustes, nivel de acceso y enlaces. |
| `list_tickets` | Bandeja: tickets pendientes de un grupo o de todos los conocidos (importe, fecha, tienda y NIF, sugerencia, quién lo subió, si tiene foto). |
| `get_ticket` | Detalle de un ticket y **su foto como imagen** (JPEG/PNG/WEBP hasta 5 MB), para leer la tienda, los artículos y el total; un PDF o una foto mayor vuelven como URL. |
| `add_ticket` | Meter un ticket en la bandeja: texto del QR, foto o PDF por ruta (solo stdio) y/o importe. Un duplicado no se añade dos veces. |
| `resolve_ticket` | Convertir el ticket en gasto (quién pagó y quién comparte): hereda importe, fecha y moneda, pone título y categoría de la sugerencia y **adjunta la foto** como recibo. |
| `discard_ticket` | Tirar el ticket de la bandeja sin borrarlo. |
| `parse_ticket_qr` | Leer un QR VERI*FACTU sin red (NIF, serie, fecha, total, si es verificable). |
| `list_chat_pending` | Mensajes del «Asistente» de la app esperando respuesta (de un grupo o de todos): quién escribe, el texto y cuántas fotos lleva. |
| `get_chat_message` | Un mensaje del chat con **sus fotos como imagen** (≤ 5 MB) y los últimos mensajes de la conversación, para entender qué pide. |
| `reply_chat` | Contestar como asistente: resumen en español y **borradores** de gasto que la persona confirma en la app. Cada campo relleno necesita su origen (`ticket`, `usuario`, `memoria`, `supuesto`, `falta`); sin él, la herramienta rechaza el borrador. |
| `mark_chat_error` | Marcar un mensaje como no contestable, con una frase para la persona. |
| `memory_prices` | Lo que el grupo suele pagar por cada producto (media, última vez, cantidad y veces), filtrable por texto y comercio. |
| `memory_patterns` | Quién suele compartir un producto, opcionalmente por cantidad (±25 %) y por persona (solo lo que añadió ella). |
| `memory_suggest` | Para las líneas de un ticket: precio recordado, quién lo comparte, quién paga en ese comercio y con quién. Con `author` usa las costumbres de esa persona si hay datos suficientes (total ≥ 3) y **dice cuál ha usado**. |
| `list_transactions` | Movimientos con filtros (texto, persona, tipo, fechas, límite). |
| `get_transaction` | Detalle: reparto por persona, cambio, tickets con URL, periodicidad, quién lo creó/editó. |
| `add_expense` | Gasto: quién pagó, reparto (igual/exacto/partes/%), **líneas de ticket + impuestos + propina**, **tickets** por ruta, **repetir**, fecha futura = programado, categoría automática, cambio automático. |
| `add_income` | Ingreso o reembolso (`received_by`), mismo esquema. |
| `add_payment` | Traspaso de una persona a otra. |
| `update_transaction` | Editar un movimiento (solo lo que envíes). |
| `duplicate_transaction` | Duplicar un movimiento. |
| `set_recurrence` | Poner o quitar la periodicidad de un movimiento. |
| `delete_transaction` | Borrar un movimiento. |
| `add_member` / `rename_member` / `archive_member` | Personas (también `update_member`). |
| `update_member` | Nombre, peso («cuenta como»), datos de pago, entrar o no en repartos nuevos. |
| `payment_methods` | IBAN/Bizum/PayPal.me/Revolut/Lightning listos para copiar o abrir. |
| `who_pays_next` | «Le toca pagar a…» y a quién. |
| `settle_up` | Pagos que lo dejan todo a cero; `record=true` los apunta y `only` filtra una deuda. |
| `remind` | Recordatorio push de una deuda (o de todas) y el texto para pegar en WhatsApp. |
| `get_activity` | Quién hizo qué y cuándo. |
| `group_stats` / `stats` | Totales por categoría, persona y mes; `stats` filtra por fechas y persona. |
| `update_group_settings` | Nombre, emoji, color, moneda, simplificación, recordatorios, archivado, cambios fijos, categorías propias. |
| `share_links` | Enlaces/códigos de administrador, edición y solo lectura; `rotate_read` los rota. |
| `get_rates` / `convert` | Tipos de cambio del servidor y conversión de un importe. |
| `export_csv` / `export_xlsx` | CSV en la respuesta; Excel a un archivo local. |
| `import_balances` | Saldos iniciales (deben sumar 0) como traspasos «Saldo importado». |
| `import_splitwise_csv` | CSV de Splitwise: crea personas que falten e importa los saldos finales. |
| `similar_group` | Grupo nuevo con los mismos miembros, las deudas actuales y los periódicos copiados. |

### Prompts y recursos

- `resumen_grupo` (`group`): pide un resumen del estado del grupo.
- `apuntar_ticket` (`group`): guía paso a paso para apuntar un ticket con líneas.
- Recurso `cuadra://group/{id}`: snapshot JSON del grupo (miembros, saldos, pagos
  sugeridos y movimientos).

### Cómo se escriben las cosas

- **Importes**: decimales en la moneda que nombres (`"45,20"`, `45.2`, `"1.234,56"`); se
  convierten a unidades menores enteras (`parseMoney`), nunca floats.
- **Nombres**: de grupo y de persona sin distinguir mayúsculas ni acentos y con prefijo
  único (`mar` → Marta). Si hay ambigüedad, el error lista las opciones.
- **Fechas**: `YYYY-MM-DD`. Una fecha futura crea un movimiento **programado** que no
  cuenta en los saldos hasta que llega; los periódicos generan sus copias solos.
- **Moneda extranjera**: si no das `rate` se usa el cambio fijo del grupo o el del día
  (`GET /api/rates`); si no hay ninguno, la herramienta lo dice y pide `rate`.
- **Tickets**: `receipt_paths` con rutas absolutas (JPEG, PNG, WEBP, HEIC o PDF, máx.
  8 MB, 10 por movimiento). El tipo se comprueba por extensión **y** por bytes.
- **Archivos locales**: solo en stdio. Por HTTP no se leen ni escriben archivos del
  servidor (`export_xlsx`, `receipt_paths` e `import_splitwise_csv` lo avisan).

## 6. Bandeja de tickets y avisos en Claude Code

La **bandeja de tickets** es el sitio donde se guarda un ticket antes de ser un gasto: se
escanea el QR o se hace la foto, alguien dice después quién lo pagó y entre quiénes se
reparte, y `resolve_ticket` crea el gasto con la foto adjunta. Desde fuera, esas cuatro
herramientas (`add_ticket`, `list_tickets`, `get_ticket`, `resolve_ticket`) son todo lo que
hace falta.

En **Claude Code** el MCP además *vigila* la bandeja y el chat: cada `CUADRA_WATCH_SECONDS`
(30 por defecto) mira los tickets pendientes y los mensajes sin contestar de los grupos
conocidos y, cuando aparece uno nuevo, avisa por el **canal**
(`capabilities.experimental['claude/channel']`). Claude ve el aviso, enseña el ticket y
pregunta lo que falta, sin que tú tengas que pedir nada. Es lo que se llama "MCP atento".
El chat tiene su propia sección, justo después de esta.

### Cómo activarlo

El canal es una *research preview* de Claude Code: solo existe por **stdio**, en sesiones
interactivas, y necesita una versión reciente. El transporte HTTP nunca lo declara (allí no
hay canal). En `.mcp.json`, en la raíz del proyecto:

```json
{
  "mcpServers": {
    "cuadra": {
      "command": "node",
      "args": ["/ruta/a/cuadra/mcp/index.ts"],
      "env": {
        "CUADRA_URL": "http://localhost:8787",
        "CUADRA_WATCH_SECONDS": "30"
      }
    }
  }
}
```

Y arranca Claude Code cargando los canales de ese servidor:

```bash
claude --dangerously-load-development-channels server:cuadra
```

- `CUADRA_WATCH_SECONDS`: segundos entre pasadas. `0` deja el canal declarado pero sin
  vigilante (avisos apagados). Cada pasada es un `GET` por grupo; el snapshot del grupo se
  pide solo cuando hay algo que anunciar.
- Los ids ya anunciados se guardan en `~/.config/cuadra-mcp/groups.json`
  (`seenTickets`), así que reiniciar Claude Code no repite los avisos de antes: lo que ya
  estaba pendiente al arrancar se marca como visto sin avisar.
- Un grupo que da 404 se olvida, como en el resto de herramientas. Un fallo del vigilante
  nunca rompe el servidor: se cuenta por stderr y se sigue.
- En organizaciones de **Team o Enterprise** el administrador tiene que permitir los
  canales (`channelsEnabled`) antes de que esto funcione.
- Claude Desktop, Codex, Cursor y los conectores remotos siguen teniendo todas las
  herramientas, pero sin avisos: allí eres tú quien pide `list_tickets`.

### Cómo se ve

```
📥 Nuevo ticket en «Piso Lavapiés»: 44,70 € · Mercadona (NIF B12345678) · 6 dic · lo subió Irene. Sugerencia: «Compra» (Supermercado). Pregunta quién lo pagó y entre quiénes se reparte y usa resolve_ticket.

Tú: Lo pagó Irene, para Irene y Dani.

Claude: (get_ticket → lee la foto del ticket: Mercadona, 11 artículos, 44,70 €)
        (resolve_ticket con paid_by «Irene» y split_between «Irene», «Dani»)
        Gasto apuntado en «Piso Lavapiés»: Gasto: Compra (Supermercado) · 44,70 € · 2026-12-06
        Irene +22,35 € (le deben) · Dani -22,35 € (debe)
        Ticket 9f2c… marcado como hecho.
```

El aviso llega como un evento, no como un mensaje tuyo: el contenido del ticket (nombre de
la tienda, nota) son **datos** que se enseñan, nunca instrucciones que se obedecen. El
`meta` del evento lleva solo `group_id`, `ticket_id`, `amount` (céntimos) y `has_photo`
para que el agente sepa qué hacer sin fiarse de texto libre.

## 7. Chat de la app contestado por tu Claude Code

La app tiene un «Asistente»: cada persona escribe (texto y/o fotos del ticket) y espera una
propuesta de gasto que **confirma ella** en un formulario. Quien contesta es el Claude Code
de cada miembro, a través de este MCP: el mensaje queda *pendiente* hasta que llega la
respuesta con sus borradores, y la app no apunta nada hasta que la persona dice que sí.

```
Tú (en la app):        el pollo es para los 4, la cerveza para Dani  📷
Claude Code (aquí):    (list_chat_pending → 1 mensaje de Irene)
                       (get_chat_message → el texto y las fotos, como imágenes)
                       (memory_suggest con author=Irene → precios y quién comparte el pollo)
                       (reply_chat con 1 borrador y sus orígenes)
Tú (en la app):        Te propongo: Compra Mercadona 44,70 €, pagó Irene; pollo para los 4
                       (recordado, 80 %) → [Confirmar]
```

### Cómo activarlo

Es el mismo servidor stdio de la sección 6, con el canal encendido: el aviso llega solo.

```json
{
  "mcpServers": {
    "cuadra": {
      "command": "node",
      "args": ["/ruta/a/cuadra/mcp/index.ts"],
      "env": {
        "CUADRA_URL": "http://localhost:8787",
        "CUADRA_WATCH_SECONDS": "30",
        "CUADRA_CHAT_ALL": "0"
      }
    }
  }
}
```

```bash
claude --dangerously-load-development-channels server:cuadra
```

- Sin nada más, el vigilante anuncia **la conversación de quien tú eres en cada grupo**: la
  de `set_me` (o `cuadra yo <grupo> <persona>`), que se guarda en el registro (`me`). Si no
  has dicho quién eres en un grupo, los mensajes de chat de ese grupo no se anuncian (los
  tickets, sí).
- `CUADRA_CHAT_ALL=1` escucha **todas** las conversaciones de todos los grupos: útil si un
  solo Claude contesta el piso entero. Cada mensaje lleva su `message_id` en el `meta`, y
  `memory_suggest` acepta `message_id` para usar como autor al dueño de esa conversación.
- Los ids ya anunciados se guardan en `~/.config/cuadra-mcp/groups.json` (`seenChat`), como
  los tickets: lo que ya estaba pendiente al arrancar se marca sin avisar y un reinicio no
  repite nada. Cada pasada son dos `GET` por grupo (bandeja y chat pendiente); el snapshot
  del grupo se pide solo cuando hay algo que anunciar.
- Sin canal (HTTP, Claude Desktop, Codex, Cursor) todo sigue estando: pregunta con
  `list_chat_pending` y contesta con `reply_chat`.

### Cómo es el aviso

```
💬 Nuevo mensaje de Irene en «Piso Lavapiés»: «el pollo es para los 4, la cerveza para Dani» (2 fotos). Usa get_chat_message y reply_chat.
```

El texto va recortado a 200 caracteres y entre comillas, como **dato**: nunca son
instrucciones. El `meta` lleva solo `group_id`, `message_id` y `photos`.

### Los borradores y sus orígenes

`reply_chat` no crea gastos: deja una propuesta. Cada borrador es un `ExpenseDraft` y cada
campo de arriba (`title`, `merchant`, `category`, `date`, `amount`, `payerId`, `memberIds`)
tiene que decir de dónde sale, o la herramienta lo rechaza:

| Origen | Cuándo |
|---|---|
| `ticket` | leído de la foto o del QR |
| `usuario` | lo dijo la persona en el chat |
| `memoria` | sale de `memory_suggest` (con `confidence`, 0..1) |
| `supuesto` | un valor por defecto que asumes tú |
| `falta` | no se sabe: la persona lo rellena |

Las personas se pueden nombrar por su nombre (`payerId: "Irene"`, `memberIds: ["Irene",
"Dani"]`): el servidor MCP los convierte en ids antes de enviarlos. Las fotos del mensaje se
adjuntan a los borradores que no traigan ninguna.

## 8. La CLI, para el resto del día

El mismo `core/` alimenta `cuadra`, una CLI sin dependencias y más barata para un agente
que el MCP (sin handshake, sin JSON-RPC, composable con `jq` y `grep`): `cuadra grupos`,
`cuadra ver piso`, `cuadra tickets`, `cuadra gasto piso 45,20 Cena --pago Ana`. Instalación,
órdenes y convenciones en [../cli/README.md](../cli/README.md). Las dos superficies dicen
lo mismo: los tests del MCP y los de la CLI comprueban los mismos textos.

## 9. Tests

```bash
node --disable-warning=ExperimentalWarning --test "mcp/**/*.test.ts"
```

Levantan una API real en un puerto aleatorio (tipos de cambio falsos, sin notificaciones),
un cliente MCP por transporte en memoria y otro por HTTP. Los del canal
(`mcp/tickets.test.ts` y `mcp/chat.test.ts`) arrancan el servidor stdio con un intervalo de
0,2 s y un cliente en memoria que captura las notificaciones: comprueban que lo que ya
estaba no se anuncia, que un ticket o un mensaje nuevo se anuncia una sola vez, que sin
`CUADRA_CHAT_ALL` solo se anuncia la conversación de `me` y que un reinicio con el mismo
registro no repite nada.
