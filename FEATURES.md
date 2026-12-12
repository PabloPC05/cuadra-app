# Cuadra — paridad con Settle Up (gratis + premium)

Lista de funcionalidades a implementar, compilada a partir de la investigación del 6 dic 2026
(web app settleup.app, API pública api.settleup.io, App Store / Google Play, settleup.io/tips y
el blog de Step Up Labs). En Cuadra todo es gratis: lo que en Settle Up es Premium va marcado [P].
Textos, nombre y diseño son propios; no se copian marcas ni textos.

## Grupos y personas
- Miembros con «cuenta como» (peso por defecto), «incluir en nuevos movimientos», «Soy yo», foto
  (cámara o galería) o iniciales, datos de pago (IBAN, Bizum, PayPal.me, Revolut, Lightning).
- «¿Quién eres?» al entrar: elegir miembro, **crear uno nuevo** o «Solo estoy mirando».
- Permisos sin cuentas: enlace de **administrador** (v2.1), de **edición** y de **solo lectura**,
  con QR que se escanea desde la app. Rotar el enlace de lectura. Administrador: borrar el grupo,
  restaurarlo, simplificación de deudas, recordatorios, rotar enlaces, transferir la administración.
- Archivar (cualquiera si está saldado; el administrador siempre) y restaurar (administrador).
  Borrar exige escribir el nombre del grupo.
- «Empezar un grupo similar / continuar en uno nuevo»: copia miembros, deudas (como «Saldo
  importado») y movimientos periódicos; opcionalmente archiva el viejo.
- Importar saldos a mano (deben sumar 0) como transferencias «Saldo importado». Importar CSV de
  Splitwise (miembros y saldos) desde el MCP.
- Color del grupo (además del emoji).

## Movimientos
- Gasto, ingreso (gasto negativo) y pago (1:1). Varios pagadores con importes.
- Reparto: simple (casillas, por defecto con los pesos), partes, importes, %, con «falta por
  repartir» y «volver al reparto simple». Pulsación larga en un miembro = solo él.
- «Por artículos» (gasto desde ticket): líneas con personas, impuestos y propina proporcionales.
- Teclado calculadora en el importe («12+3,5»).
- Fecha (también futura = **programado**), categoría, nota, **tickets** (fotos) [P], **repetir**
  cada N días/semanas/meses/años hasta una fecha [P]; los generados avisan a todos.
- Multimoneda: tipo de cambio automático del día (editable); «usar este cambio en adelante»;
  cambiar todos los tipos del grupo a la vez y recalcular [P].
- Detalle del movimiento: «Ana pagó X por Y», reparto por persona, cambio y convertido, tickets,
  periodicidad, quién lo creó/editó; menú editar, **duplicar**, eliminar, repetir.
- Autocompletar categoría por el concepto [P]; **autocategorizar** en bloque [P]; categorías
  propias (emoji + nombre + color) [P].

## Saldos y pagos
- Círculos: tamaño según la deuda, quien más debe en el centro = **«le toca pagar a…»**; tocar un
  círculo abre un gasto nuevo con esa persona como pagadora.
- Deudas sugeridas con o sin simplificación; «Saldar» (pago prellenado) y **«Saldar todo»**.
- «¿Cómo se ha calculado?»: explicación (pagado, consumido, saldo, pagos).
- Ver las deudas en otra moneda (solo visualización, con el cambio del día).
- Datos de pago del acreedor al saldar: copiar IBAN, **QR SEPA (EPC)** para la app del banco,
  abrir PayPal.me/Revolut con el importe, Lightning.
- **Recordar** a alguien que pague (push) [P] y «Recordar a todos» [P]; recordatorio automático
  de deudas antiguas (ajuste del grupo).

## Historial, avisos y búsqueda
- **Actividad**: quién hizo qué y cuándo.
- **Notificaciones push** al añadir/editar/borrar movimientos, periódicos generados, recordatorios.
- Búsqueda por concepto, nota, persona o **importe**; filtros por fechas, tipo, persona y
  categoría; lista agrupada por día con cabeceras de mes y total mensual.
- Sin conexión: se ve la última copia y los movimientos se guardan en cola y se envían al volver.

## Estadísticas [P]
- Evolución del gasto por día/semana/mes/trimestre/año; gasto por categoría; consumido y pagado
  por persona; gasto por moneda; filtros de fechas y persona.

## Exportar
- CSV y **Excel (.xlsx)** [P] con hojas de movimientos, saldos, pagos sugeridos, categorías y
  personas; compartir por correo u otras apps.

## Para agentes de IA
- Servidor MCP con todas las operaciones, por stdio (Claude Code, Claude Desktop, Codex, Cursor,
  Gemini CLI, OpenCode…) y por HTTP remoto con token (`/mcp`), para usarlo con Claude o cualquier
  agente.

No incluido (sin equivalente razonable o plataformas muertas): anuncios y pago Premium, widgets
de pantalla de inicio, asistentes de voz antiguos, inicio de sesión con cuentas.
