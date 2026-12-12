// Purchase memory ("memoria de compras"): prices per item and shop, participation patterns
// and the suggestions the assistant form uses. Computed from the itemised expenses of the
// group, with the shop coming from the filed ticket (name, else NIF) or the transaction title.
// Every suite runs a real server on a random port over a temporary data directory.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { ApiError, GroupSnapshot, SuggestResult } from '../shared/api.ts';
import { splitFromItems } from '../shared/domain.ts';
import type {
  ChatMessage,
  Member,
  ParticipationPattern,
  PriceMemory,
  ReceiptItem,
  Ticket,
  Transaction,
} from '../shared/types.ts';
import { createApp } from './app.ts';
import type { AppOptions } from './app.ts';

interface TestApp {
  base: string;
  dataDir: string;
  close(): Promise<void>;
}

async function serve(options: AppOptions): Promise<TestApp> {
  const server = createApp(options);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('El servidor de prueba no tiene puerto');
  }
  return {
    base: `http://127.0.0.1:${address.port}`,
    dataDir: options.dataDir,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

/** Server over a fresh temporary data directory (removed on close). */
async function startApp(overrides: Partial<AppOptions> = {}): Promise<TestApp> {
  const dataDir = overrides.dataDir ?? mkdtempSync(join(tmpdir(), 'cuadra-memory-'));
  const ownDir = overrides.dataDir === undefined;
  const app = await serve({ ...overrides, dataDir });
  return {
    ...app,
    async close() {
      await app.close();
      if (ownDir) rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

interface HttpResponse {
  status: number;
  text: string;
  json: unknown;
}

async function http(
  app: TestApp,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<HttpResponse> {
  const init: RequestInit = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    (init.headers as Record<string, string>)['content-type'] = 'application/json';
  }
  const res = await fetch(app.base + path, init);
  const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
  let json: unknown;
  try {
    json = text === '' ? undefined : (JSON.parse(text) as unknown);
  } catch {
    json = undefined;
  }
  return { status: res.status, text, json };
}

function errorOf(response: HttpResponse): ApiError {
  assert.ok(response.json, `se esperaba un cuerpo JSON, llegó: ${response.text}`);
  return response.json as ApiError;
}

async function createGroup(
  app: TestApp,
  names: string[] = ['Ana', 'Luis', 'Marta', 'Paco'],
): Promise<GroupSnapshot> {
  const res = await http(app, 'POST', '/api/groups', {
    name: 'Casa',
    emoji: '🏠',
    currency: 'EUR',
    members: names,
  });
  assert.equal(res.status, 201, `crear grupo: ${res.text}`);
  return res.json as GroupSnapshot;
}

function memberNamed(group: GroupSnapshot, name: string): Member {
  const member = group.group.members.find((candidate) => candidate.name === name);
  assert.ok(member, `falta el miembro ${name}`);
  return member;
}

/** Text of an AEAT ticket QR for `amount` cents on `date` (YYYY-MM-DD). */
function qrText(nif: string, numserie: string, amount: number, date: string): string {
  const [year, month, day] = date.split('-');
  const params = new URLSearchParams({
    nif,
    numserie,
    fecha: `${day}-${month}-${year}`,
    importe: (amount / 100).toFixed(2),
  });
  return `https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR?${params.toString()}`;
}

async function addTransaction(
  app: TestApp,
  groupId: string,
  body: Record<string, unknown>,
  authorId?: string,
): Promise<Transaction> {
  const res = await http(app, 'POST', `/api/groups/${groupId}/transactions`, body, {
    ...(authorId === undefined ? {} : { 'x-cuadra-author': authorId }),
  });
  assert.equal(res.status, 201, `crear movimiento: ${res.text}`);
  return res.json as Transaction;
}

/** An itemised expense whose split is exactly the one splitFromItems computes. */
function purchaseBody(
  payerId: string,
  date: string,
  items: ReceiptItem[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const itemization = { items, tax: 0, tip: 0 };
  const { amount, split } = splitFromItems(itemization);
  return {
    kind: 'expense',
    title: 'Mercadona',
    category: 'groceries',
    amount,
    currency: 'EUR',
    rate: 1,
    date,
    payers: [{ memberId: payerId, amount }],
    split,
    note: '',
    itemization,
    ...extra,
  };
}

/** A plain expense without itemisation (counts for the merchant, not for prices). */
function plainBody(
  payerId: string,
  title: string,
  amount: number,
  date: string,
): Record<string, unknown> {
  return {
    kind: 'expense',
    title,
    category: 'groceries',
    amount,
    currency: 'EUR',
    rate: 1,
    date,
    payers: [{ memberId: payerId, amount }],
    split: { mode: 'equal', parts: [{ memberId: payerId, value: 1 }] },
    note: '',
  };
}

async function addTicket(
  app: TestApp,
  groupId: string,
  options: { nif: string; numserie: string; amount: number; date: string; merchant: string },
): Promise<Ticket> {
  const res = await http(app, 'POST', `/api/groups/${groupId}/tickets`, {
    qrText: qrText(options.nif, options.numserie, options.amount, options.date),
    merchant: options.merchant,
  });
  assert.equal(res.status, 201, `crear ticket: ${res.text}`);
  return res.json as Ticket;
}

async function fileTicket(
  app: TestApp,
  groupId: string,
  ticketId: string,
  transactionId: string,
): Promise<void> {
  const res = await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${ticketId}`, {
    status: 'done',
    transactionId,
  });
  assert.equal(res.status, 200, `archivar ticket: ${res.text}`);
}

async function prices(app: TestApp, token: string, query = ''): Promise<PriceMemory[]> {
  const res = await http(app, 'GET', `/api/groups/${token}/memory/prices${query}`);
  assert.equal(res.status, 200, `precios: ${res.text}`);
  return res.json as PriceMemory[];
}

async function patterns(
  app: TestApp,
  token: string,
  query: string,
): Promise<ParticipationPattern[]> {
  const res = await http(app, 'GET', `/api/groups/${token}/memory/patterns${query}`);
  assert.equal(res.status, 200, `patrones: ${res.text}`);
  return res.json as ParticipationPattern[];
}

async function suggest(
  app: TestApp,
  token: string,
  body: Record<string, unknown>,
): Promise<SuggestResult> {
  const res = await http(app, 'POST', `/api/groups/${token}/memory/suggest`, body);
  assert.equal(res.status, 200, `sugerencias: ${res.text}`);
  return res.json as SuggestResult;
}

function idsOf(pattern: ParticipationPattern): string[] {
  return pattern.memberIds;
}

describe('memoria de compras', () => {
  let app: TestApp;
  let groupId: string;
  let ana: Member;
  let luis: Member;
  let marta: Member;
  let paco: Member;
  let readToken: string;

  /**
   * Five Mercadona tickets with "Pollo 2 kg": four shared by Ana, Luis, Marta and Paco,
   * one by Ana, Luis and Marta (probability 0.8 for the four). Paid by Ana four times and
   * by Luis twice, the last one a manual "Mercadona" expense without itemisation.
   */
  before(async () => {
    app = await startApp({ pushService: null });
    const created = await createGroup(app);
    groupId = created.group.id;
    readToken = created.group.readToken as string;
    ana = memberNamed(created, 'Ana');
    luis = memberNamed(created, 'Luis');
    marta = memberNamed(created, 'Marta');
    paco = memberNamed(created, 'Paco');

    const everyone = [ana.id, luis.id, marta.id, paco.id];
    const dates = ['2026-01-05', '2026-01-12', '2026-01-19', '2026-01-26'];

    // Four tickets of 12,00 € with the pollo shared by everybody (the first one adds queso).
    for (const [index, date] of dates.entries()) {
      const items: ReceiptItem[] = [
        { title: 'Pollo 2 kg', amount: 1200, memberIds: everyone },
      ];
      if (index === 0) {
        items.push({ title: 'Queso', amount: 900, memberIds: [ana.id, luis.id], qty: 500, unit: 'g' });
      }
      if (index === 1) {
        items.push({ title: 'Cerveza x6', amount: 450, memberIds: everyone });
        items.push({
          title: 'Pechuga de pollo 1 kg',
          amount: 800,
          memberIds: [ana.id, marta.id],
        });
      }
      const transaction = await addTransaction(
        app,
        groupId,
        purchaseBody(ana.id, date, items),
        ana.id,
      );
      const ticket = await addTicket(app, groupId, {
        nif: 'B12345678',
        numserie: `A-${index + 1}`,
        amount: transaction.amount,
        date,
        merchant: 'Mercadona',
      });
      await fileTicket(app, groupId, ticket.id, transaction.id);
    }

    // Fifth purchase, no ticket: the merchant falls back to the title, and only three share.
    const last = await addTransaction(
      app,
      groupId,
      purchaseBody(
        luis.id,
        '2026-02-02',
        [{ title: 'Pollo 2 kg', amount: 1000, memberIds: [ana.id, luis.id, marta.id] }],
      ),
      luis.id,
    );
    assert.ok(last.id);

    // A plain expense of the same shop: counts for payers/members, not for prices.
    await addTransaction(
      app,
      groupId,
      plainBody(luis.id, 'Mercadona', 500, '2026-02-05'),
      luis.id,
    );
  });

  after(async () => {
    await app.close();
  });

  it('agrupa los precios por producto y comercio', async () => {
    const list = await prices(app, groupId, '?q=pollo');
    assert.equal(list.length, 2, 'pollo y pechuga de pollo');
    const pollo = list[0] as PriceMemory;
    assert.equal(pollo.itemKey, 'pollo');
    assert.equal(pollo.title, 'Pollo 2 kg');
    assert.equal(pollo.merchant, 'Mercadona');
    assert.equal(pollo.currency, 'EUR');
    assert.equal(pollo.lastAmount, 1000);
    assert.equal(pollo.avgAmount, 1160);
    assert.equal(pollo.qty, 2);
    assert.equal(pollo.unit, 'kg');
    assert.equal(pollo.unitPrice, 500);
    assert.equal(pollo.count, 5);
    assert.equal(pollo.lastDate, '2026-02-02');

    const pechuga = list[1] as PriceMemory;
    assert.equal(pechuga.itemKey, 'pechuga de pollo');
    assert.equal(pechuga.count, 1);
    assert.equal(pechuga.unitPrice, 800);
  });

  it('convierte la cantidad escrita en la línea (qty/unit explícitos)', async () => {
    const [queso] = await prices(app, groupId, '?q=queso');
    assert.ok(queso);
    assert.equal(queso.itemKey, 'queso');
    assert.equal(queso.lastAmount, 900);
    assert.equal(queso.qty, 0.5);
    assert.equal(queso.unit, 'kg');
    assert.equal(queso.unitPrice, 1800);

    const [cerveza] = await prices(app, groupId, '?q=cerveza');
    assert.ok(cerveza);
    assert.equal(cerveza.qty, 6);
    assert.equal(cerveza.unit, 'ud');
    assert.equal(cerveza.unitPrice, 75);
  });

  it('filtra por comercio con merchantKey y por texto', async () => {
    const byMerchant = await prices(app, groupId, '?merchant=MERCADONA');
    assert.equal(byMerchant.length, 4, 'pollo, pechuga, queso y cerveza');

    const none = await prices(app, groupId, '?merchant=lidl');
    assert.deepEqual(none, []);

    const byNif = await prices(app, groupId, '?merchant=B12345678');
    assert.deepEqual(byNif, [], 'el comercio guardado es el nombre, no el NIF');

    const queso = await prices(app, groupId, '?q=queso&merchant=mercadona');
    assert.equal(queso.length, 1);

    const unknown = await prices(app, groupId, '?q=caballa');
    assert.deepEqual(unknown, []);
  });

  it('limita y pagina los precios (más recientes primero)', async () => {
    const all = await prices(app, groupId);
    assert.deepEqual(
      all.map((price) => price.itemKey),
      ['pollo', 'cerveza', 'pechuga de pollo', 'queso'],
      'ordenado por la fecha del último precio',
    );
    const limited = await prices(app, groupId, '?limit=2');
    assert.deepEqual(
      limited.map((price) => price.itemKey),
      ['pollo', 'cerveza'],
    );
    const tooMany = await http(app, 'GET', `/api/groups/${groupId}/memory/prices?limit=101`);
    assert.equal(tooMany.status, 400, tooMany.text);
    const bad = await http(app, 'GET', `/api/groups/${groupId}/memory/prices?limit=2.5`);
    assert.equal(bad.status, 400, bad.text);
  });

  it('calcula los conjuntos de participantes con su probabilidad', async () => {
    const list = await patterns(app, groupId, '?item=Pollo');
    assert.equal(list.length, 2);
    const everyone = [ana.id, luis.id, marta.id, paco.id].sort();
    const three = [ana.id, luis.id, marta.id].sort();

    const four = list[0] as ParticipationPattern;
    assert.equal(four.itemKey, 'pollo');
    assert.deepEqual(idsOf(four), everyone);
    assert.equal(four.count, 4);
    assert.equal(four.total, 5);
    assert.equal(four.probability, 0.8);

    const threePattern = list[1] as ParticipationPattern;
    assert.deepEqual(idsOf(threePattern), three);
    assert.equal(threePattern.count, 1);
    assert.equal(threePattern.total, 5);
    assert.equal(threePattern.probability, 0.2);
  });

  it('limita los patrones a la cantidad pedida (±25%)', async () => {
    const atTwo = await patterns(app, groupId, '?item=Pollo&qty=2');
    assert.equal(atTwo.length, 2);
    assert.equal(atTwo[0]?.count, 4);
    assert.equal((atTwo[0] as ParticipationPattern).probability, 0.8);

    // 1 kg is outside the ±25% of 2 kg: no known purchase in that range.
    const atOne = await patterns(app, groupId, '?item=pollo&qty=1');
    assert.deepEqual(atOne, []);

    const badQty = await http(
      app,
      'GET',
      `/api/groups/${groupId}/memory/patterns?item=pollo&qty=0`,
    );
    assert.equal(badQty.status, 400, badQty.text);

    const noItem = await http(app, 'GET', `/api/groups/${groupId}/memory/patterns`);
    assert.equal(noItem.status, 400, noItem.text);
  });

  it('usa el NIF del ticket cuando no hay nombre y el título sin ticket', async () => {
    const created = await createGroup(app, ['Ana', 'Luis']);
    const anaId = created.group.members[0]?.id as string;
    const luisId = created.group.members[1]?.id as string;

    const withTicket = await addTransaction(
      app,
      created.group.id,
      purchaseBody(anaId, '2026-04-01', [
        { title: 'Leche 1L', amount: 100, memberIds: [anaId] },
      ]),
      anaId,
    );
    const ticket = await addTicket(app, created.group.id, {
      nif: 'B99999999',
      numserie: 'L-1',
      amount: 100,
      date: '2026-04-01',
      merchant: '',
    });
    await fileTicket(app, created.group.id, ticket.id, withTicket.id);

    await addTransaction(
      app,
      created.group.id,
      purchaseBody(luisId, '2026-04-02', [
        { title: 'Leche 1L', amount: 120, memberIds: [luisId] },
      ], { title: 'Lidl' }),
      luisId,
    );

    const list = await prices(app, created.group.id, '?q=leche');
    assert.equal(list.length, 2);
    assert.equal(list[0]?.merchant, 'Lidl');
    assert.equal(list[1]?.merchant, 'B99999999');
  });

  it('sugiere precio, patrones y quién paga en el comercio', async () => {
    const result = await suggest(app, groupId, {
      merchant: 'Mercadona',
      items: [
        { title: 'Pollo 2 kg' },
        { title: 'Queso 500 g' },
        { title: 'Pan' },
      ],
    });

    assert.equal(result.items.length, 3);
    const pollo = result.items[0];
    assert.ok(pollo);
    assert.equal(pollo.itemKey, 'pollo');
    assert.equal(pollo.qty, 2);
    assert.equal(pollo.unit, 'kg');
    assert.equal(pollo.price?.merchant, 'Mercadona');
    assert.equal(pollo.price?.unitPrice, 500);
    assert.equal(pollo.patterns[0]?.probability, 0.8);
    assert.equal(pollo.patterns[0]?.count, 4);

    const queso = result.items[1];
    assert.ok(queso);
    assert.equal(queso.price?.unitPrice, 1800);
    assert.equal(queso.qty, 0.5);

    const pan = result.items[2];
    assert.ok(pan);
    assert.equal(pan.itemKey, 'pan');
    assert.equal(pan.price, null);
    assert.deepEqual(pan.patterns, []);

    // Six expenses at Mercadona (four tickets + one manual + one plain): Ana paid 4, Luis 2.
    assert.deepEqual(
      result.payers.map((payer) => [payer.memberId, payer.count]),
      [
        [ana.id, 4],
        [luis.id, 2],
      ],
    );
    assert.equal(result.payers[0]?.probability, 4 / 6);
    assert.equal(result.members[0]?.count, 4);
    assert.equal(result.members[0]?.total, 6);
    const allFour = [ana.id, luis.id, marta.id, paco.id].sort();
    assert.deepEqual(result.members[0]?.memberIds, allFour);
    assert.equal(result.members[0]?.probability, 4 / 6);
    assert.equal(result.byAuthor, null, 'sin authorId no hay estadísticas propias');
  });

  it('restringe las estadísticas al autor cuando se pide', async () => {
    const result = await suggest(app, groupId, {
      merchant: 'Mercadona',
      authorId: luis.id,
      items: [{ title: 'Pollo 2 kg' }],
    });

    assert.ok(result.byAuthor);
    assert.deepEqual(
      result.byAuthor.payers.map((payer) => [payer.memberId, payer.count]),
      [[luis.id, 2]],
    );
    assert.equal(result.byAuthor.payers[0]?.probability, 1);
    assert.equal(result.byAuthor.members.length, 2, 'el ticket de 3 y el gasto manual');
    const ownItems = result.byAuthor.items[0];
    assert.ok(ownItems);
    assert.equal(ownItems.length, 1, 'solo compró pollo en una de sus compras');
    assert.deepEqual(ownItems[0]?.memberIds, [ana.id, luis.id, marta.id].sort());
    assert.equal(ownItems[0]?.probability, 1);

    // Without a shop, the per-author statistics cover everything Luis added.
    const overall = await suggest(app, groupId, {
      authorId: luis.id,
      items: [{ title: 'Pollo 2 kg' }],
    });
    assert.ok(overall.byAuthor);
    assert.deepEqual(
      overall.byAuthor.payers.map((payer) => [payer.memberId, payer.count]),
      [[luis.id, 2]],
    );
    assert.equal(overall.byAuthor.members.length, 2);

    const unknown = await http(app, 'POST', `/api/groups/${groupId}/memory/suggest`, {
      merchant: 'Mercadona',
      authorId: 'no-soy-del-grupo',
      items: [{ title: 'Pollo' }],
    });
    assert.equal(unknown.status, 400, unknown.text);
    assert.equal(errorOf(unknown).details?.length, 1);
  });

  it('prefiere el mismo comercio y cae a cualquier comercio', async () => {
    const created = await createGroup(app, ['Ana', 'Luis']);
    const anaId = created.group.members[0]?.id as string;

    // Same item bought in two shops: only one has a ticket with the merchant name.
    await addTransaction(
      app,
      created.group.id,
      purchaseBody(anaId, '2026-05-01', [{ title: 'Pan', amount: 100, memberIds: [anaId] }], {
        title: 'Panadería',
      }),
    );
    await addTransaction(
      app,
      created.group.id,
      purchaseBody(anaId, '2026-05-02', [{ title: 'Pan', amount: 150, memberIds: [anaId] }], {
        title: 'Lidl',
      }),
    );

    const elsewhere = await suggest(app, created.group.id, {
      merchant: 'Lidl',
      items: [{ title: 'Pan' }],
    });
    assert.equal(elsewhere.items[0]?.price?.merchant, 'Lidl');
    assert.equal(elsewhere.items[0]?.price?.lastAmount, 150);

    const unknownShop = await suggest(app, created.group.id, {
      merchant: 'Carrefour',
      items: [{ title: 'Pan' }],
    });
    assert.equal(unknownShop.items[0]?.price?.merchant, 'Lidl', 'cae al más reciente');

    const noShop = await suggest(app, created.group.id, {
      items: [{ title: 'Pan' }],
    });
    assert.equal(noShop.items[0]?.price?.merchant, 'Lidl');
    assert.deepEqual(noShop.payers, []);
    assert.deepEqual(noShop.members, []);
  });

  it('deja leer la memoria con el enlace de solo lectura', async () => {
    const list = await prices(app, readToken, '?q=pollo');
    assert.equal(list.length, 2);

    const patternsAsReader = await patterns(app, readToken, '?item=pollo');
    assert.equal(patternsAsReader.length, 2);

    const suggested = await suggest(app, readToken, {
      merchant: 'Mercadona',
      items: [{ title: 'Pollo 2 kg' }],
    });
    assert.equal(suggested.items[0]?.price?.merchant, 'Mercadona');
  });

  it('valida el cuerpo de las sugerencias', async () => {
    const noItems = await http(app, 'POST', `/api/groups/${groupId}/memory/suggest`, {
      merchant: 'Mercadona',
      items: [],
    });
    assert.equal(noItems.status, 400, noItems.text);

    const noTitle = await http(app, 'POST', `/api/groups/${groupId}/memory/suggest`, {
      merchant: 'Mercadona',
      items: [{ amount: 100 }],
    });
    assert.equal(noTitle.status, 400, noTitle.text);

    const badQty = await http(app, 'POST', `/api/groups/${groupId}/memory/suggest`, {
      items: [{ title: 'Pan', qty: 0 }],
    });
    assert.equal(badQty.status, 400, badQty.text);

    const badAmount = await http(app, 'POST', `/api/groups/${groupId}/memory/suggest`, {
      items: [{ title: 'Pan', amount: 1.5 }],
    });
    assert.equal(badAmount.status, 400, badAmount.text);

    const wrongMethod = await http(app, 'GET', `/api/groups/${groupId}/memory/suggest`);
    assert.equal(wrongMethod.status, 405, wrongMethod.text);
  });

  it('devuelve listas vacías en un grupo sin compras', async () => {
    const created = await createGroup(app, ['Ana']);
    assert.deepEqual(await prices(app, created.group.id), []);
    assert.deepEqual(await patterns(app, created.group.id, '?item=pan'), []);

    const result = await suggest(app, created.group.id, {
      merchant: 'Mercadona',
      items: [{ title: 'Pan' }],
    });
    assert.deepEqual(result.items[0]?.price, null);
    assert.deepEqual(result.items[0]?.patterns, []);
    assert.deepEqual(result.payers, []);
    assert.deepEqual(result.members, []);
  });

  it('no guarda nada en la actividad ni cambia la versión al consultar', async () => {
    const before = await http(app, 'GET', `/api/groups/${groupId}`);
    const version = (before.json as GroupSnapshot).group.version;
    await prices(app, groupId);
    await suggest(app, groupId, { merchant: 'Mercadona', items: [{ title: 'Pollo' }] });
    const after = await http(app, 'GET', `/api/groups/${groupId}`);
    assert.equal((after.json as GroupSnapshot).group.version, version);
  });

  it('el chat no alimenta la memoria por sí solo', async () => {
    const created = await createGroup(app, ['Ana']);
    const anaId = created.group.members[0]?.id as string;
    const message = await http(app, 'POST', `/api/groups/${created.group.id}/chat`, {
      authorId: anaId,
      text: 'apunta pollo 2 kg',
    });
    assert.equal(message.status, 201, message.text);
    assert.equal((message.json as ChatMessage).role, 'user');
    assert.deepEqual(await prices(app, created.group.id), []);
  });
});
