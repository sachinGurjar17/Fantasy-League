import { useEffect, useState } from 'react';
import { db } from '../firebase';
import { loadActivePlayersCatalog } from '../lib/catalogBundles';
import type { Player } from '../types';

export function usePlayerPool() {
  const [pool, setPool] = useState<Player[]>([]);
  const [loading, setLoading] = useState(Boolean(db));
  const [error, setError] = useState('');

  useEffect(() => {
    if (!db) {
      setLoading(false);
      return;
    }
    let active = true;

    loadActivePlayersCatalog(db)
      .then((players) => {
        if (active) setPool(players);
      })
      .catch((err) => {
        console.error('Could not load the Firestore player pool', err);
        if (active) {
          setPool([]);
          setError('Could not load the official player pool.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  return { players: pool, loading, error };
}
