import { useState } from 'react';
import type { Player } from '../types';

type PlayerAvatarProps = {
  player: Pick<Player, 'name' | 'avatar' | 'imageUrl'>;
  className?: string;
};

export function PlayerAvatar({ player, className = '' }: PlayerAvatarProps) {
  const [failedImageUrl, setFailedImageUrl] = useState('');

  const classes = `avatar ${className}`.trim();
  if (player.imageUrl && failedImageUrl !== player.imageUrl) {
    return (
      <img
        className={`${classes} player-avatar-image`}
        src={player.imageUrl}
        alt={player.name}
        loading="lazy"
        decoding="async"
        onError={() => setFailedImageUrl(player.imageUrl ?? '')}
      />
    );
  }

  return (
    <span className={classes} role="img" aria-label={player.name}>
      {player.avatar}
    </span>
  );
}
