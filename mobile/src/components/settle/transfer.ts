// A «Pago» between two members, the transaction every settle flow writes. Shared by the
// settle sheet and «Saldar todo» so both produce exactly the same movement.

import { todayISO, type Cents, type CurrencyCode, type ISODate, type TransactionInput } from '@/lib/domain';

export function transferInput(
  fromId: string,
  toId: string,
  amount: Cents,
  currency: CurrencyCode,
  date: ISODate = todayISO(),
): TransactionInput {
  return {
    kind: 'transfer',
    title: 'Pago',
    category: 'transfer',
    amount,
    currency,
    rate: 1,
    date,
    payers: [{ memberId: fromId, amount }],
    split: { mode: 'exact', parts: [{ memberId: toId, value: amount }] },
    note: '',
    receipts: [],
    recurrence: null,
    itemization: null,
  };
}
