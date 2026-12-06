import { useEffect, useState } from 'react';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { uniquePlayers } from '../lib/playerIdentity';
import type { Player, Position } from '../types';

function fromDocument(id: string, value: Record<string, unknown>): Player | null {
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  const club = typeof value.club === 'string' ? value.club.trim() : '';
  const position = value.position;
  const price = Number(value.price);
  const goalApi =
    value.goalApi && typeof value.goalApi === 'object' && !Array.isArray(value.goalApi)
      ? (value.goalApi as Record<string, unknown>)
      : {};
  const topLevelImageUrl = typeof value.imageUrl === 'string' ? value.imageUrl.trim() : '';
  const nestedImageUrl = typeof goalApi.imageUrl === 'string' ? goalApi.imageUrl.trim() : '';
  const candidateImageUrl = topLevelImageUrl || nestedImageUrl;
  const imageUrl = candidateImageUrl || undefined;
  if (
    !name ||
    !club ||
    !['GK', 'DEF', 'MID', 'FWD'].includes(String(position)) ||
    !Number.isFinite(price) ||
    price <= 0
  )
    return null;
  return {
    id,
    name,
    club,
    position: position as Position,
    price,
    active: value.active === true,
    imageUrl,
    goalApiId:
      typeof value.goalApiId === 'string'
        ? value.goalApiId
        : typeof goalApi.id === 'string'
          ? goalApi.id
          : undefined,
    apiFootballId: typeof value.apiFootballId === 'string' ? value.apiFootballId : undefined,
    avatar: name
      .split(' ')
      .map((part) => part[0])
      .join('')
      .slice(0, 2),
  };
}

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

    getDocs(query(collection(db, 'players'), where('active', '==', true)))
      .then((snapshot) => {
        if (!active) return;
        setPool(
          uniquePlayers(
            snapshot.docs
              .map((document) => fromDocument(document.id, document.data()))
              .filter((player): player is Player => player !== null),
          ),
        );
      })
      .catch((error) => {
        console.error('Could not load the Firestore player pool', error);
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
