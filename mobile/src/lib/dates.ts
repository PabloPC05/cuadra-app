// Spanish date labels for lists and pickers.
import { todayISO } from './domain';

const MONTHS_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sept', 'oct', 'nov', 'dic'];
const MONTHS_LONG = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

function parse(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
}

export function isoFromDate(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}

export function dateFromIso(iso: string): Date {
  return parse(iso);
}

/** "Hoy", "Ayer", "3 dic" (this year) or "3 dic 2025". */
export function dayLabel(iso: string): string {
  const today = todayISO();
  if (iso === today) return 'Hoy';
  const y = parse(today);
  y.setDate(y.getDate() - 1);
  if (iso === isoFromDate(y)) return 'Ayer';
  const d = parse(iso);
  const base = `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
  return d.getFullYear() === parse(today).getFullYear() ? base : `${base} ${d.getFullYear()}`;
}

/** "diciembre de 2026" for a "YYYY-MM" key. */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${MONTHS_LONG[(m ?? 1) - 1]} de ${y}`;
}

/** "3 de diciembre de 2026". */
export function longDate(iso: string): string {
  const d = parse(iso);
  return `${d.getDate()} de ${MONTHS_LONG[d.getMonth()]} de ${d.getFullYear()}`;
}
