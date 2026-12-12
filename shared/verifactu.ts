// Reader for the QR code printed on Spanish tickets and invoices (VERI*FACTU, Orden
// HAC/1177/2024, art. 21). The QR is a URL of the tax agency (AEAT) with four fields:
//   https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR?nif=B12345678&numserie=A-321&fecha=05-01-2025&importe=567.00
// "ValidarQRNoVerifactu" is the same format for systems in the non-VERI*FACTU mode, and
// prewww2.aeat.es is the test environment. No dependencies; runs in Node and React Native.

import type { Cents, ISODate } from './types.ts';

export interface VerifactuQr {
  /** Tax id of the seller (NIF/CIF), upper case, 9 characters. */
  nif: string;
  /** Series + number of the ticket, as printed (decoded). */
  numserie: string;
  /** Issue date "YYYY-MM-DD" (the QR carries DD-MM-YYYY). */
  date: ISODate;
  /** Total in euro cents. */
  amount: Cents;
  /** true for VERI*FACTU systems (the AEAT can match it), false for "NoVerifactu". */
  verifiable: boolean;
  /** true when the QR points at the AEAT test environment. */
  test: boolean;
  /** The URL as read (useful to open the AEAT check page). */
  url: string;
}

const HOSTS: Readonly<Record<string, boolean>> = {
  // host -> is test environment
  'www2.agenciatributaria.gob.es': false,
  'www1.agenciatributaria.gob.es': false,
  'sede.agenciatributaria.gob.es': false,
  'prewww2.aeat.es': true,
  'prewww1.aeat.es': true,
};

/**
 * Parses the text of a scanned QR. Returns null when it is not an AEAT ticket QR or a
 * field is missing/invalid. Amount accepts "567.00", "567", "567,00" and negatives are
 * rejected (refund tickets are entered by hand as income).
 */
export function parseVerifactuQr(text: string): VerifactuQr | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!(host in HOSTS)) return null;
  const path = url.pathname;
  if (!/\/ValidarQR(NoVerifactu)?$/i.test(path)) return null;

  const nif = (url.searchParams.get('nif') ?? '').trim().toUpperCase();
  const numserie = (url.searchParams.get('numserie') ?? '').trim();
  const fecha = (url.searchParams.get('fecha') ?? '').trim();
  const importe = (url.searchParams.get('importe') ?? '').trim().replace(',', '.');

  if (!/^[0-9A-Z]{9}$/.test(nif)) return null;
  if (numserie === '' || numserie.length > 60) return null;
  const dm = /^(\d{2})-(\d{2})-(\d{4})$/.exec(fecha);
  if (!dm) return null;
  const date = `${dm[3]}-${dm[2]}-${dm[1]}`;
  const check = new Date(Date.UTC(Number(dm[3]), Number(dm[2]) - 1, Number(dm[1])));
  if (check.getUTCDate() !== Number(dm[1]) || check.getUTCMonth() !== Number(dm[2]) - 1) return null;
  const am = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(importe);
  if (!am) return null;
  const amount = Number(am[1]) * 100 + Number((am[2] ?? '0').padEnd(2, '0'));
  if (!Number.isSafeInteger(amount) || amount <= 0) return null;

  return {
    nif,
    numserie,
    date,
    amount,
    verifiable: !/NoVerifactu$/i.test(path),
    test: HOSTS[host] === true,
    url: url.toString(),
  };
}

/** Identity of a ticket for duplicate detection: same seller + same series/number. */
export function ticketKey(qr: Pick<VerifactuQr, 'nif' | 'numserie'>): string {
  return `${qr.nif}|${qr.numserie}`;
}
