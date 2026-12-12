// Edit one movement, presented as a modal sheet on top of the group screen.

import { useLocalSearchParams } from 'expo-router';

import { TransactionEditor } from '@/components/editor/TransactionEditor';

export default function EditTransactionScreen() {
  const { gid, tid } = useLocalSearchParams<{ gid: string; tid: string }>();
  if (!gid || !tid) return null;
  return <TransactionEditor gid={gid} tid={tid} />;
}
