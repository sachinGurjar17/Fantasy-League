import { useEffect, useState, type FormEvent } from 'react';
import { Check, Search, X } from 'lucide-react';
import {
  collection,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../../firebase';
import { PlayerAvatar } from '../PlayerAvatar';
import { samePlayerIdentity } from '../../lib/playerIdentity';
import { writePlayersCatalogBundle } from '../../lib/catalogBundles';
import { invalidateCachePrefix } from '../../lib/clientCache';
import { DEFAULT_FOOTBALL_SCORING, type Player, type Position } from '../../types';
import {
  canApplyEstimatedPrice,
  estimatePlayerPrice,
  estimatedPricePatch,
  scoringFromConfig,
} from '../../lib/playerPricing';

type AdminPlayersProps = {
  playersList: Player[];
  setPlayersList: (players: Player[]) => void;
  setNotice: (message: string) => void;
};

export function AdminPlayers({ playersList, setPlayersList, setNotice }: AdminPlayersProps) {
  const [search, setSearch] = useState('');
  const [selectedClub, setSelectedClub] = useState('all');
  const [catalogScope, setCatalogScope] = useState<'current' | 'all'>('current');
  const [editing, setEditing] = useState<Player | null>(null);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [scoring, setScoring] = useState(DEFAULT_FOOTBALL_SCORING);
  const currentPlayers = playersList.filter((player) => Boolean(player.officialIslId));
  const scopedPlayers = catalogScope === 'current' ? currentPlayers : playersList;
  const clubs = [...new Set(scopedPlayers.map((player) => player.club.trim()).filter(Boolean))].sort(
    (left, right) => left.localeCompare(right),
  );
  const filteredPlayers = scopedPlayers.filter((player) => {
    const matchesSearch = player.name.toLowerCase().includes(search.trim().toLowerCase());
    const matchesClub = selectedClub === 'all' || player.club === selectedClub;
    return matchesSearch && matchesClub;
  });
  const eligiblePlayers = filteredPlayers.filter(canApplyEstimatedPrice);

  useEffect(() => {
    if (!db) return;
    void getDoc(doc(db, 'config', 'footballScoring'))
      .then((snapshot) => {
        if (snapshot.exists()) setScoring(scoringFromConfig(snapshot.data()));
      })
      .catch((error) => {
        console.warn('Could not load custom scoring for price estimates; using defaults.', error);
      });
  }, []);

  function applyEstimateLocally(player: Player): Player {
    return { ...player, ...estimatedPricePatch(player, estimatePlayerPrice(player, scoring)) };
  }

  async function applyEstimate(player: Player) {
    if (!db) {
      setNotice('Connect Firebase before updating player prices.');
      return;
    }
    if (!canApplyEstimatedPrice(player)) {
      setNotice(`${player.name} has a manual price, which the estimate will not replace.`);
      return;
    }
    const nextPlayer = applyEstimateLocally(player);
    try {
      await updateDoc(doc(db, 'players', player.id), {
        ...estimatedPricePatch(player, estimatePlayerPrice(player, scoring)),
        updatedAt: serverTimestamp(),
      });
      setPlayersList(playersList.map((item) => (item.id === player.id ? nextPlayer : item)));
      invalidateCachePrefix('admin:all-players');
      setNotice(
        `${player.name} estimated price set to ${nextPlayer.price.toFixed(1)} CR. The player remains ${player.active ? 'active' : 'inactive'}.`,
      );
    } catch (error) {
      setNotice(
        error instanceof Error
          ? `Could not set estimate: ${error.message}`
          : 'Could not set the estimated price.',
      );
    }
  }

  async function applyAllEstimates() {
    if (!db) {
      setNotice('Connect Firebase before updating player prices.');
      return;
    }
    const targets = filteredPlayers.filter(canApplyEstimatedPrice);
    if (!targets.length) {
      setNotice('Every player already has a manual or current estimated price.');
      return;
    }
    const confirmed = window.confirm(
      `Apply estimated prices to ${targets.length} unpriced or previously estimated players? Existing manual prices will be skipped, and players will not be activated.`,
    );
    if (!confirmed) return;

    setBulkSaving(true);
    const committedIds: string[] = [];
    try {
      for (let index = 0; index < targets.length; index += 400) {
        const chunk = targets.slice(index, index + 400);
        const firestore = db;
        const batch = writeBatch(firestore);
        chunk.forEach((player) => {
          batch.update(doc(firestore, 'players', player.id), {
            ...estimatedPricePatch(player, estimatePlayerPrice(player, scoring)),
            updatedAt: serverTimestamp(),
          });
        });
        await batch.commit();
        committedIds.push(...chunk.map((player) => player.id));
      }
      const committed = new Set(committedIds);
      const updatedPlayers = playersList.map((player) =>
        committed.has(player.id) ? applyEstimateLocally(player) : player,
      );
      setPlayersList(updatedPlayers);
      invalidateCachePrefix('admin:all-players');
      if (db) await writePlayersCatalogBundle(db, updatedPlayers).catch(() => undefined);
      setNotice(
        `Applied estimated prices to ${committedIds.length} players. Manual prices were preserved; players remain inactive until you activate them.`,
      );
    } catch (error) {
      if (committedIds.length) {
        const committed = new Set(committedIds);
        setPlayersList(
          playersList.map((player) =>
            committed.has(player.id) ? applyEstimateLocally(player) : player,
          ),
        );
      }
      setNotice(
        `Price update stopped after ${committedIds.length} players were saved. ${error instanceof Error ? error.message : 'Check Firestore access and retry.'}`,
      );
    } finally {
      setBulkSaving(false);
    }
  }

  async function savePlayer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!db) {
      setNotice('Connect Firebase before saving players.');
      return;
    }
    const form = new FormData(event.currentTarget);
    const name = String(form.get('name')).trim();
    const player: Player = {
      id: editing?.id ?? doc(collection(db, 'players')).id,
      name,
      club: String(form.get('club')).trim(),
      position: String(form.get('position')) as Position,
      positionMissing: false,
      price: Number(form.get('price')),
      active: true,
      avatar: name
        .split(' ')
        .map((part) => part[0])
        .join('')
        .slice(0, 2)
        .toUpperCase(),
      imageUrl: editing?.imageUrl,
      goalApiId: editing?.goalApiId,
      officialIslId: editing?.officialIslId,
      apiFootballId: editing?.apiFootballId,
      source: editing?.goalApiId
        ? 'goal-api'
        : editing?.apiFootballId
          ? 'api-football'
          : editing?.officialIslId
            ? 'indian-super-league'
            : 'manual',
      aggregateStatistics: editing?.aggregateStatistics,
      priceSource: 'manual',
      fantasyPriceSet: true,
      needsReview: false,
      reviewReasons: [],
      manualOverrideFields: [
        ...new Set([
          ...(editing?.manualOverrideFields ?? []),
          'name',
          'club',
          'position',
          'price',
          'active',
        ]),
      ],
    };
    const duplicate = playersList.find(
      (existing) => existing.id !== player.id && samePlayerIdentity(existing, player),
    );
    if (duplicate) {
      setNotice(`${duplicate.name} is already in the player pool for ${duplicate.club}.`);
      return;
    }

    setSaving(true);
    try {
      if (db) {
        await setDoc(
          doc(db, 'players', player.id),
          {
            name: player.name,
            club: player.club,
            position: player.position,
            price: player.price,
            active: player.active,
            source: player.source,
            goalApiId: player.goalApiId ?? null,
            officialIslId: player.officialIslId ?? null,
            apiFootballId: player.apiFootballId ?? null,
            priceSource: 'manual',
            fantasyPriceSet: true,
            needsReview: false,
            reviewReasons: [],
            manualOverrideFields: player.manualOverrideFields,
            updatedAt: serverTimestamp(),
          },
          { merge: true },
        );
      }
      const updatedPlayers = editing
        ? playersList.map((existing) => (existing.id === editing.id ? player : existing))
        : [player, ...playersList];
      setPlayersList(updatedPlayers);
      invalidateCachePrefix('admin:all-players');
      if (db) await writePlayersCatalogBundle(db, updatedPlayers).catch(() => undefined);
      setNotice(`${player.name} saved to the player pool.`);
      setEditing(null);
      setCreating(false);
    } catch (error) {
      setNotice(
        error instanceof Error
          ? `Could not save player: ${error.message}`
          : 'Could not save player. Check admin permissions.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(player: Player) {
    if (!db) {
      setNotice('Connect Firebase before changing player status.');
      return;
    }
    if (!player.active && (player.fantasyPriceSet === false || player.needsReview)) {
      setNotice(
        'Resolve the imported profile review and save its fantasy price before activation.',
      );
      return;
    }
    const active = !player.active;
    try {
      await updateDoc(doc(db, 'players', player.id), { active, updatedAt: serverTimestamp() });
      const updatedPlayers = playersList.map((item) =>
        item.id === player.id ? { ...item, active } : item,
      );
      setPlayersList(updatedPlayers);
      invalidateCachePrefix('admin:all-players');
      await writePlayersCatalogBundle(db, updatedPlayers).catch(() => undefined);
      setNotice(`${player.name} ${active ? 'added to' : 'removed from'} the active player pool.`);
    } catch (error) {
      setNotice(
        error instanceof Error
          ? `Could not update player: ${error.message}`
          : 'Could not update player. Check admin permissions.',
      );
    }
  }

  function closeEditor() {
    setCreating(false);
    setEditing(null);
  }

  return (
    <>
      <section className="admin-card player-market-card">
        <div className="card-heading">
          <div>
            <h3>Player market</h3>
            <p>Manage the current ISL squads, or switch to all records to review older profiles.</p>
          </div>
          <button
            className="button small"
            onClick={() => {
              setCatalogScope('all');
              setSelectedClub('all');
              setCreating(true);
            }}
          >
            + Add player
          </button>
        </div>
        <div className="admin-filters">
          <label className="searchbox">
            <Search size={15} />
            <input
              aria-label="Search player list"
              placeholder="Search players"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <label className="team-filter">
            Catalog
            <select
              aria-label="Choose current or all player records"
              value={catalogScope}
              onChange={(event) => {
                setCatalogScope(event.target.value as 'current' | 'all');
                setSelectedClub('all');
              }}
            >
              <option value="current">2026/27 squads ({currentPlayers.length})</option>
              <option value="all">All profiles ({playersList.length})</option>
            </select>
          </label>
          <label className="team-filter">
            Team
            <select
              aria-label="Filter players by team"
              value={selectedClub}
              onChange={(event) => setSelectedClub(event.target.value)}
            >
              <option value="all">All teams</option>
              {clubs.map((club) => (
                <option value={club} key={club}>
                  {club}
                </option>
              ))}
            </select>
          </label>
          <span>{filteredPlayers.length} players shown</span>
          <button
            className="button small estimate-all-button"
            onClick={() => void applyAllEstimates()}
            disabled={bulkSaving || eligiblePlayers.length === 0}
          >
            {bulkSaving ? 'Applying…' : `Apply estimates · ${eligiblePlayers.length}`}
          </button>
        </div>
        <p className="price-estimate-note">
          Estimate model: positional base plus 0.5 CR for each estimated point per appearance above
          2, rounded to 0.5 CR (maximum 15 CR). It uses available imported goals, assists,
          appearances and cards with your Game Settings scoring. Missing stats are marked partial;
          unavailable minutes and clean-sheet detail are not guessed. Estimates are suggestions, not
          official FPL prices. Manual prices are never replaced.
        </p>
        {filteredPlayers.length === 0 ? (
          <div className="admin-empty">
            {playersList.length
              ? 'No players match this search and team filter.'
              : 'No players in the pool yet. Add the first player to get started.'}
          </div>
        ) : (
          <div className="admin-table player-market-table">
            <div className="admin-table-head player-table-head">
              <span>PLAYER</span>
              <span>POSITION</span>
              <span>CLUB</span>
              <span>PRICE</span>
              <span>EST. PTS / APP</span>
              <span>SUGGESTED PRICE</span>
              <span>STATUS</span>
              <span>ACTIONS</span>
            </div>
            {filteredPlayers.map((player) => {
              const estimate = estimatePlayerPrice(player, scoring);
              return (
                <div className="admin-row player-admin-row" key={player.id}>
                  <b>
                    <PlayerAvatar player={player} className="tiny" />
                    <span>
                      {player.name}
                      {player.needsReview && (
                        <small className="score-source">
                          Review: {player.reviewReasons?.join(', ') || 'profile fields'}
                        </small>
                      )}
                    </span>
                  </b>
                  <span>{player.positionMissing ? 'Review' : player.position}</span>
                  <span>{player.club}</span>
                  <span>{player.fantasyPriceSet ? `${player.price.toFixed(1)} CR` : '—'}</span>
                  <span className="estimate-points-cell">
                    {estimate.pointsPerAppearance === undefined
                      ? '—'
                      : `${estimate.pointsPerAppearance.toFixed(1)} pts`}
                    <small>
                      {estimate.appearances
                        ? `${estimate.appearances} ${estimate.appearances === 1 ? 'app' : 'apps'}${estimate.appearances < 5 ? ' · small sample' : ''}`
                        : 'No stats'}
                    </small>
                  </span>
                  <span className="estimate-price-cell">
                    {estimate.price.toFixed(1)} CR
                    <small className={`estimate-confidence ${estimate.confidence}`}>
                      {estimate.confidence === 'complete'
                        ? 'Inputs complete'
                        : estimate.confidence === 'partial'
                          ? 'Partial inputs'
                          : 'Position baseline'}
                    </small>
                  </span>
                  <span
                    className={`status ${player.fantasyPriceSet === false || player.needsReview ? 'draft' : player.active ? 'published' : 'draft'}`}
                  >
                    {player.fantasyPriceSet === false
                      ? 'Set price'
                      : player.needsReview
                        ? 'Review'
                        : player.active
                          ? 'Active'
                          : 'Inactive'}
                  </span>
                  <div>
                    {canApplyEstimatedPrice(player) && (
                      <button onClick={() => void applyEstimate(player)}>Use estimate</button>
                    )}
                    <button onClick={() => setEditing(player)}>Edit</button>
                    <button onClick={() => void toggleActive(player)}>
                      {player.active ? 'Deactivate' : 'Activate'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {(creating || editing) && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => event.target === event.currentTarget && closeEditor()}
        >
          <form className="edit-modal" onSubmit={(event) => void savePlayer(event)}>
            <button
              type="button"
              className="modal-close"
              aria-label="Close player editor"
              onClick={closeEditor}
            >
              <X size={18} />
            </button>
            <div className="eyebrow">PLAYER MARKET</div>
            <h3>{editing ? 'Update player details' : 'Add a player'}</h3>
            <label>
              Full name
              <input
                name="name"
                required
                maxLength={80}
                defaultValue={editing?.name}
                placeholder="Player name"
              />
            </label>
            <label>
              Club
              <input
                name="club"
                required
                maxLength={80}
                defaultValue={editing?.club}
                placeholder="Club name"
              />
            </label>
            <div className="form-two">
              <label>
                Position
                <select
                  name="position"
                  required
                  defaultValue={editing?.positionMissing ? '' : (editing?.position ?? 'MID')}
                >
                  {editing?.positionMissing && (
                    <option value="" disabled>
                      Choose a position
                    </option>
                  )}
                  {['GK', 'DEF', 'MID', 'FWD'].map((position) => (
                    <option key={position}>{position}</option>
                  ))}
                </select>
              </label>
              <label>
                Price
                <input
                  name="price"
                  type="number"
                  min="0.5"
                  step="0.5"
                  required
                  defaultValue={
                    editing && editing.fantasyPriceSet !== false ? editing.price : undefined
                  }
                />
                {editing && (
                  <small>
                    Suggestion: {estimatePlayerPrice(editing, scoring).price.toFixed(1)} CR
                  </small>
                )}
              </label>
            </div>
            <div className="modal-actions">
              <button type="button" className="button secondary" onClick={closeEditor}>
                Cancel
              </button>
              <button className="button" disabled={saving}>
                {saving ? 'Saving…' : editing ? 'Save changes' : 'Add player'} <Check size={15} />
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
