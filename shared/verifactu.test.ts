import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseVerifactuQr, ticketKey } from './verifactu.ts';

const BASE = 'https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR';

describe('parseVerifactuQr', () => {
  it('reads the four fields of a VERI*FACTU ticket', () => {
    const qr = parseVerifactuQr(`${BASE}?nif=B88752210&numserie=1%2F25A-321&fecha=05-01-2025&importe=567.00`);
    assert.deepEqual(
      { ...qr, url: undefined },
      { nif: 'B88752210', numserie: '1/25A-321', date: '2025-01-05', amount: 56700, verifiable: true, test: false, url: undefined },
    );
  });

  it('accepts the non-VERI*FACTU mode, the test host, comma and one-decimal amounts', () => {
    const qr = parseVerifactuQr(`https://prewww2.aeat.es/wlpl/TIKE-CONT/ValidarQRNoVerifactu?nif=89890001K&numserie=12345678-G33&fecha=01-09-2024&importe=241,4`);
    assert.equal(qr?.verifiable, false);
    assert.equal(qr?.test, true);
    assert.equal(qr?.amount, 24140);
    assert.equal(qr?.date, '2024-09-01');
  });

  it('upper-cases the NIF and trims surrounding spaces', () => {
    assert.equal(parseVerifactuQr(`  ${BASE}?nif=b88752210&numserie=7&fecha=31-12-2026&importe=3  `)?.nif, 'B88752210');
  });

  it('rejects other URLs, missing fields and impossible values', () => {
    for (const text of [
      'hola',
      'cuadra://g/abc',
      `https://evil.example.com/wlpl/TIKE-CONT/ValidarQR?nif=B88752210&numserie=1&fecha=05-01-2025&importe=1`,
      `${BASE}?numserie=1&fecha=05-01-2025&importe=1`,
      `${BASE}?nif=B8875&numserie=1&fecha=05-01-2025&importe=1`,
      `${BASE}?nif=B88752210&fecha=05-01-2025&importe=1`,
      `${BASE}?nif=B88752210&numserie=1&fecha=2025-01-05&importe=1`,
      `${BASE}?nif=B88752210&numserie=1&fecha=31-02-2025&importe=1`,
      `${BASE}?nif=B88752210&numserie=1&fecha=05-01-2025&importe=-3.00`,
      `${BASE}?nif=B88752210&numserie=1&fecha=05-01-2025&importe=0.00`,
      `${BASE}?nif=B88752210&numserie=1&fecha=05-01-2025&importe=1.234`,
    ]) {
      assert.equal(parseVerifactuQr(text), null, text);
    }
  });

  it('builds a stable key for duplicates', () => {
    assert.equal(ticketKey({ nif: 'B88752210', numserie: 'A-1' }), 'B88752210|A-1');
  });
});
