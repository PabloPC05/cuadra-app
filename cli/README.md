# cuadra — la CLI

Repartir gastos desde una terminal, sin dependencias y sin SDK: `node` a secas con
TypeScript recortado. Es la misma lógica que el servidor MCP (vive en `core/`), así que la
CLI y el MCP dicen exactamente lo mismo y cuestan lo mismo de mantener.

```
cuadra grupos
· 🏠 Piso Chamberí · 3 miembros · 128,40 €
1 grupo
```

## Instalar

No hay que instalar nada: el repo ya la tiene.

```bash
npm run cuadra -- grupos          # desde el repo
./bin/cuadra grupos              # el lanzador, para el PATH
ln -s "$PWD/bin/cuadra" ~/.local/bin/cuadra
```

`bin/cuadra` ejecuta:

```bash
node --experimental-strip-types --disable-warning=ExperimentalWarning cli/cuadra.ts "$@"
```

Node ≥ 22.6 necesita `--experimental-strip-types`; Node 24 lo acepta igual. Cero
dependencias de ejecución: solo `node:` y `shared/`.

## Entorno

| Variable | Qué es |
|---|---|
| `CUADRA_URL` | la API, por defecto `http://localhost:8787` |
| `CUADRA_TOKEN` | la clave del servidor (`shared/api.ts`, «SERVER KEY»): manda en todos los grupos |
| `CUADRA_REGISTRY` | la lista de grupos y quién eres en cada uno, por defecto `~/.config/cuadra/grupos.json` |

Con `CUADRA_TOKEN` la CLI lista los grupos con `GET /api/groups`, los llama por su id
interno y viaja **solo** en la cabecera `Authorization: Bearer …`: nunca en una URL, ni en
el cuerpo, ni en la salida (un agente puede enmascararla sin miedo). Sin la clave se usa
el registro de tokens de grupo: `cuadra unirse cuadra://g/<token>` guarda el grupo y su
nombre, y a partir de ahí `cuadra ver piso` funciona. También se lee el registro del MCP
(`~/.config/cuadra-mcp/groups.json`) si existe.

Quién eres en cada grupo (para que la actividad diga quién hizo qué) se guarda con
`cuadra yo <grupo> <persona>` y viaja en `X-Cuadra-Author`; `--como <persona>` lo cambia
solo para esa orden.

## Formato de la salida

- Una línea por cosa, campos separados por ` · `.
- Una línea final con el total cuando tiene sentido (`3 grupos`, `12 movimientos`).
- Sin adornos ni cabeceras; colores **solo** si la salida es una terminal (`NO_COLOR` los
  apaga).
- `--json` en cualquier orden: sale el JSON estructurado (el mismo `structuredContent`
  del MCP), listo para `jq`.
- Los importes van en la moneda del grupo, con coma decimal y espacio duro antes del
  símbolo (`12,50 €`); las fechas, en `AAAA-MM-DD`.

## Códigos de salida

| Código | Qué ha pasado |
|---|---|
| 0 | bien |
| 1 | la operación o la API han fallado (mensaje en español y sus detalles) |
| 2 | la orden está mal escrita: orden o opción desconocida, falta un argumento, nombre ambiguo |
| 3 | no se puede hablar con el servidor (red) o contesta algo ilegible |

## Lo que se puede deshacer: `--si`

Lo destructivo o difícil de deshacer **no se hace** sin `--si`: sin él la orden explica
qué pasaría y sale con código 2.

| Orden | Qué pide `--si` |
|---|---|
| `borrar` | borrar un movimiento |
| `descartar-ticket` | tirar un ticket de la bandeja |
| `borrar-grupo` | borrar el grupo con sus movimientos y fotos |
| `ajustes --archivar` / `--restaurar` | archivar o restaurar el grupo |
| `enlaces --rotar-lectura` | romper el enlace de solo lectura que ya repartiste |
| `importar-saldos` | apuntar traspasos «Saldo importado» |
| `importar-splitwise` | lo mismo, desde un CSV |
| `grupo-similar --archivar-viejo` | además archivar el grupo original |

## Simular: `--simular`

Cualquier escritura acepta `--simular`: hace las lecturas necesarias (para resolver
nombres e importes) y **enseña la petición** —método, ruta y cuerpo JSON— sin mandarla.
Sale con 0.

```
$ cuadra gasto piso 12,50 Café --pago Ana --simular
POST /api/groups/D3Tj4O3Ren8O7hQv3_pPPg/transactions
{
  "kind": "expense",
  "title": "Café",
  "amount": 1250,
  ...
}
```

## Importes, fechas y repartos

- Importes: `12,50`, `12.50`, `12+3,5` (la calculadora de la app), `1.234,56`.
- Fechas: `2026-12-31`, `31/12/2026`, `hoy`, `ayer`, `5 de enero` (el año que viene si ya
  pasó).
- Repetición: `--repetir mes`, `--repetir semana:2`, `--repetir año:1:hasta 2027-01-01`.
- Reparto: `--reparto iguales` (por defecto), `importes`, `partes` o `porcentaje`, con
  `--valores Ana=1,Luis=2`. El reparto por defecto usa los pesos de «cuenta como».

## Órdenes

### Grupos

```bash
cuadra grupos                                   # los grupos con su gente y lo gastado
cuadra grupos --todos                           # también los archivados
cuadra grupos --json | jq '.groups[].name'
cuadra ver piso                                 # saldos, quién paga, pagos y tickets
cuadra ver piso --json
```

### Movimientos

```bash
cuadra movimientos piso
cuadra movimientos piso --persona Ana --desde 2026-01-01 --limite 5
cuadra movimientos piso --buscar cena --tipo gasto --categoria comida
cuadra movimiento piso AbC123                    # detalle: reparto, tickets, autor
```

### Apuntar

```bash
cuadra gasto piso 45,20 Cena --pago Ana
cuadra gasto piso 45,20 Cena --pago Ana --para Ana,Luis
cuadra gasto piso 30 Taxi --pago Luis=20,Ana=10            # varios pagadores
cuadra gasto piso 90 Cena --pago Ana --reparto porcentaje --valores Ana=60,Luis=40
cuadra gasto piso 12 Café --pago Ana --categoria comida --nota "con propina"
cuadra gasto piso 30 Hotel --pago Ana --moneda USD --cambio 0,92
cuadra gasto piso 300 Alquiler --pago Ana --repetir mes:hasta 2027-01-01
cuadra gasto piso 18 Menú --pago Ana --foto ~/ticket.jpg
cuadra ingreso piso 30 Devolución --pago Luis --para Ana,Luis
cuadra pago piso Luis Ana 22,10 --fecha ayer
cuadra editar piso AbC123 --importe 50 --nota "con propina"
cuadra duplicar piso AbC123
cuadra borrar piso AbC123 --si
```

### Saldos

```bash
cuadra saldar piso                              # los pagos que lo dejan a cero
cuadra saldar piso --apuntar                    # y los apunta
cuadra saldar piso --de Luis --a Ana --apuntar  # solo ese
cuadra recordar piso Luis                       # push y texto para WhatsApp
cuadra recordar piso --todos
```

### Tickets

```bash
cuadra tickets                                  # la bandeja de todos los grupos
cuadra tickets piso --estado todos
cuadra ticket-nuevo piso --qr "https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR?nif=B12345678&numserie=A-321&fecha=05-01-2025&importe=44.70"
cuadra ticket-nuevo piso --foto ~/ticket.jpg --importe 44,70 --comercio Mercadona
cuadra tickets piso --json | jq -r '.tickets[0].id'
cuadra ticket piso AbC123 --foto /tmp/ticket.jpg   # te descarga la foto
cuadra apuntar-ticket piso AbC123 --pago Ana --para Ana,Luis
cuadra descartar-ticket piso AbC123 --si
cuadra qr "https://.../ValidarQR?nif=B12345678&numserie=A-321&fecha=05-01-2025&importe=44.70"
```

`cuadra qr` lee el QR de un ticket español (VERI*FACTU) sin red: NIF, serie, fecha, total
y si es del entorno de pruebas.

### Chat y memoria

El «Asistente» de la app: lo que escribe cada persona (texto y/o fotos del ticket) queda
pendiente hasta que su asistente contesta con una propuesta que ella confirma en la app.
La CLI lee y contesta esos mensajes, y consulta la memoria de compras en la que se apoya.

```bash
cuadra chat                                     # los mensajes pendientes de todos los grupos
cuadra chat piso                                # solo los de un grupo
cuadra chat --json | jq -r '.messages[].id'
cuadra chat-mensaje piso AbC123                 # el texto y la conversación
cuadra chat-mensaje piso AbC123 --fotos ~/fotos/piso   # y descarga sus fotos
cuadra responder piso AbC123 "Te propongo: Compra Mercadona 44,70 €, pagó Ana" \
  --borrador '{"title":"Compra Mercadona","amount":"44,70","payerId":"Ana",'\
'"memberIds":["Ana","Luis"],"fields":{"title":{"source":"ticket"},'\
'"amount":{"source":"ticket"},"payerId":{"source":"usuario"},'\
'"memberIds":{"source":"memoria","confidence":0.8}}}'
cuadra responder piso AbC123 "Mira, así" --borrador-archivo ~/borradores.json
cuadra chat-error piso AbC123 --motivo "No se lee la foto, ¿me la mandas otra vez?"
cuadra memoria precios piso pollo --comercio Mercadona
cuadra memoria patrones piso "pechuga de pollo" --cantidad 2 --de Ana
cuadra memoria sugerir piso --comercio Mercadona --items "pollo 2kg,cerveza x6" --de Ana
```

- `responder` **no apunta ningún gasto**: deja la respuesta y los borradores, y la persona
  los confirma en la app. Un mensaje ya contestado no se contesta otra vez.
- Cada borrador es un `ExpenseDraft`; las personas se pueden nombrar por su nombre y los
  importes con coma (`"44,70"`). Cada campo de arriba (`title`, `merchant`, `category`,
  `date`, `amount`, `payerId`, `memberIds`) necesita su origen en `fields` —`ticket`,
  `usuario`, `memoria` (con `confidence`), `supuesto` o `falta`—: sin él la orden sale con
  código 1 y dice cuál falta. `--borrador` se puede repetir y `--borrador-archivo` acepta un
  borrador o una lista.
- `chat-error` marca el mensaje con error para que la persona sepa que se vio y no se pudo
  contestar.
- `memoria` sale de los gastos **por artículos**: sin líneas no hay precios. Con `--de` se
  usan las costumbres de esa persona cuando hay datos suficientes (3 o más) y el resultado
  dice cuál ha usado.

### Personas

```bash
cuadra personas piso
cuadra anadir-persona piso Lucía
cuadra persona piso Marta --nombre "Marta G." --cuenta-como 2
cuadra persona piso Ana --datos-pago "ES91 2100 0418 4502 0005 1332"
cuadra persona piso Ana --incluir no      # la archiva: fuera de los repartos nuevos
cuadra persona piso Ana --foto ~/ana.jpg
```

### Grupos (crear y compartir)

```bash
cuadra crear-grupo "Piso Chamberí" --personas Ana,Luis,Marta --emoji 🏠 --moneda EUR
cuadra unirse cuadra://g/AbC123…
cuadra yo piso Ana                              # quién eres en ese grupo
cuadra yo piso                                  # comprobar
cuadra enlaces piso                             # administrador, edición y solo lectura
cuadra enlaces piso --rotar-lectura --si
cuadra ajustes piso --simplificar si --recordatorios no
cuadra ajustes piso --nombre "Piso 2027" --emoji 🏡
cuadra ajustes piso --archivar --si
cuadra grupo-similar piso --nombre "Piso 2027"
cuadra olvidar piso                             # fuera de la lista local, no del servidor
cuadra borrar-grupo "Piso viejo" --si
```

### Importar

```bash
cuadra importar-saldos piso Ana=12,5 Luis=-12,5 --si
cuadra importar-splitwise piso ~/splitwise-piso.csv --si
```

### Datos y estadísticas

```bash
cuadra actividad piso --limite 5
cuadra estadisticas piso --desde 2026-01-01 --hasta 2026-06-30 --persona Ana
cuadra exportar piso --csv > piso.csv
cuadra exportar piso --csv --a ~/piso.csv
cuadra exportar piso --xlsx --a ~/piso.xlsx
cuadra cambio EUR USD 100
cuadra cambio EUR JPY 100 --fecha 2026-01-15
```

### Ayuda

```bash
cuadra --help
cuadra --version
cuadra gasto --help        # la ayuda de una orden, con su ejemplo
```

## Nombres de grupos y personas

Se aceptan el nombre, el prefijo único del nombre (sin acentos ni mayúsculas: `piso` para
«Piso Chamberí», `cádiz` para «Viaje a Cádiz»), el id o el enlace `cuadra://g/<token>`.
Si encaja con varias cosas, la orden sale con código 2 y dice con cuáles: escribe más
letras.

## Para agentes

La salida está pensada para leerse y para `grep`: sin cabeceras, sin colores cuando hay
tubería y con `--json` cuando hace falta parsear. `--simular` deja comprobar una escritura
sin efectos, y `--si` obliga a que alguien decida sobre lo que no se puede deshacer.
