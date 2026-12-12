// Order of the home list, remembered on the device: by name (alphabetical) or by date
// (most recently changed group first). Kept out of the store because it is a display
// preference of this phone, not something the group shares.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useState } from 'react';

export type GroupSort = 'name' | 'date';

const KEY = 'cuadra:home-sort';
const DEFAULT_SORT: GroupSort = 'date';

export function useGroupSort(): [GroupSort, (sort: GroupSort) => void] {
  const [sort, setSortState] = useState<GroupSort>(DEFAULT_SORT);

  useEffect(() => {
    let cancelled = false;
    void AsyncStorage.getItem(KEY)
      .then((raw) => {
        if (cancelled || (raw !== 'name' && raw !== 'date')) return;
        setSortState(raw);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const setSort = useCallback((next: GroupSort) => {
    setSortState(next);
    void AsyncStorage.setItem(KEY, next).catch(() => undefined);
  }, []);

  return [sort, setSort];
}

/** Sorts a copy of the list: date = newest change first, ties and name = alphabetical. */
export function sortGroups<T extends { name: string; updatedAt: string }>(rows: T[], sort: GroupSort): T[] {
  const byName = (a: T, b: T) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' });
  return [...rows].sort((a, b) => {
    if (sort === 'date') {
      const byDate = b.updatedAt.localeCompare(a.updatedAt);
      if (byDate !== 0) return byDate;
    }
    return byName(a, b);
  });
}
