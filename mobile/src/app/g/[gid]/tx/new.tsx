// New movement, presented as a modal sheet on top of the group screen.
//
// Prefill params other screens pass:
//   duplicate=<tid>   a copy of that movement, dated today, without tickets nor repetition
//   ticket=<tid>      the ticket of the inbox this movement files (amount, date, shop, photo)
//   payer=<memberId>  that person paid it (the balance circles, "paga X")
//   kind=expense|income|transfer
//   from, to, amount  the two sides and the amount of a payment

import { useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';

import { TransactionEditor, type TransactionEditorOptions } from '@/components/editor/TransactionEditor';
import type { TransactionKind } from '@/lib/domain';

const KINDS: readonly TransactionKind[] = ['expense', 'income', 'transfer'];

/** Route params arrive as a string, or as an array when the URL repeats them. */
function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

export default function NewTransactionScreen() {
  const params = useLocalSearchParams<{
    gid: string | string[];
    duplicate?: string | string[];
    ticket?: string | string[];
    payer?: string | string[];
    kind?: string | string[];
    from?: string | string[];
    to?: string | string[];
    amount?: string | string[];
  }>();
  const gid = first(params.gid);
  const duplicate = first(params.duplicate);
  const ticket = first(params.ticket);
  const payer = first(params.payer);
  const kindParam = first(params.kind);
  const from = first(params.from);
  const to = first(params.to);
  const amount = first(params.amount);

  const options = useMemo<TransactionEditorOptions | undefined>(() => {
    const next: TransactionEditorOptions = {};
    if (duplicate) next.duplicate = duplicate;
    if (ticket) next.ticket = ticket;
    if (payer) next.payer = payer;
    if (KINDS.includes(kindParam as TransactionKind)) next.kind = kindParam as TransactionKind;
    if (from) next.from = from;
    if (to) next.to = to;
    if (amount) next.amount = amount;
    return Object.keys(next).length > 0 ? next : undefined;
  }, [duplicate, ticket, payer, kindParam, from, to, amount]);

  if (!gid) return null;
  return <TransactionEditor gid={gid} options={options} />;
}
