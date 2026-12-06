import type { User as FirebaseUser } from 'firebase/auth';
import type { Squad } from '../types';

export type Session = {
  user: FirebaseUser | null;
  profile: { username?: string; role?: string } | null;
};

export const emptySquad: Squad = {
  playerIds: [],
  startingXI: [],
  benchPlayerIds: [],
  captainId: '',
  viceCaptainId: '',
};
