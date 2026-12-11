import { useEffect, useState, type FormEvent } from 'react';
import { Check, Settings } from 'lucide-react';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import {
  DEFAULT_FOOTBALL_SCORING,
  DEFAULT_RULES,
  type FootballScoring,
  type Position,
  type Rules,
} from '../../types';
import { normalizeFootballScoring, normalizeSeasonRules } from '../../lib/seasonConfig';
import {
  invalidateSeasonCache,
  loadAllMatchdaysCached,
  loadSeasonConfigCached,
} from '../../lib/seasonCache';

export function SettingsPanel() {
  const [rules, setRules] = useState<Rules>(DEFAULT_RULES);
  const [footballScoring, setFootballScoring] = useState<FootballScoring>(DEFAULT_FOOTBALL_SCORING);
  const [seasonName, setSeasonName] = useState('ISL Fantasy Season');
  const [currentMatchdayId, setCurrentMatchdayId] = useState('');
  const [matchdays, setMatchdays] = useState<Array<{ id: string; name: string }>>([]);
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!db) return;
    const firestore = db;
    Promise.all([
      loadSeasonConfigCached(firestore),
      loadAllMatchdaysCached(firestore),
      getDoc(doc(firestore, 'config', 'footballScoring')),
    ])
      .then(([config, cachedMatchdays, footballScoringSnapshot]) => {
        if (Object.keys(config).length > 0) {
          setRules(normalizeSeasonRules(config));
          setSeasonName(String(config.seasonName ?? 'ISL Fantasy Season'));
          setCurrentMatchdayId(String(config.currentMatchdayId ?? ''));
        }
        setMatchdays(
          cachedMatchdays.map((snapshot) => ({
            id: snapshot.id,
            name: snapshot.name,
          })),
        );
        if (footballScoringSnapshot.exists()) {
          const scoringConfig = footballScoringSnapshot.data();
          setFootballScoring(normalizeFootballScoring(scoringConfig));
        }
      })
      .catch((error) =>
        setStatus(error instanceof Error ? error.message : 'Could not load season settings.'),
      );
  }, []);

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!db) {
      setStatus('Connect Firebase to save the season settings.');
      return;
    }
    setSaving(true);
    setStatus('');
    try {
      await setDoc(
        doc(db, 'config', 'season'),
        { ...rules, rulesVersion: 2, automaticSubstitutions: true, seasonName, currentMatchdayId },
        { merge: true },
      );
      invalidateSeasonCache();
      setStatus('Season settings saved. The squad picker will use the selected gameweek.');
    } catch (error) {
      setStatus(
        error instanceof Error
          ? error.message
          : 'Could not save season settings. Check admin permissions.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function saveFootballScoring(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!db) {
      setStatus('Connect Firebase to save football scoring rules.');
      return;
    }
    setSaving(true);
    setStatus('');
    try {
      await setDoc(
        doc(db, 'config', 'footballScoring'),
        { ...footballScoring, scoringVersion: 2 },
        { merge: true },
      );
      setStatus(
        'Fixture player scoring rules saved for future calculations and published snapshots.',
      );
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not save football scoring rules.');
    } finally {
      setSaving(false);
    }
  }

  function updateFootballScoring<K extends keyof FootballScoring>(
    key: K,
    value: FootballScoring[K],
  ) {
    setFootballScoring((previous) => ({ ...previous, [key]: value }));
  }

  function updateRule<K extends keyof Rules>(key: K, value: Rules[K]) {
    setRules((previous) => ({ ...previous, [key]: value }));
  }

  return (
    <section className="admin-card">
      <div className="card-heading">
        <div>
          <h3>
            <Settings size={16} /> Season configuration
          </h3>
          <p>Set the gameweek open for squad changes and adjust scoring rules.</p>
        </div>
      </div>
      <form className="settings-form" onSubmit={(event) => void saveSettings(event)}>
        <label>
          Season name
          <input value={seasonName} onChange={(event) => setSeasonName(event.target.value)} />
        </label>
        <label>
          Current gameweek
          <select
            value={currentMatchdayId}
            onChange={(event) => setCurrentMatchdayId(event.target.value)}
          >
            <option value="">Choose a gameweek</option>
            {matchdays.map((matchday) => (
              <option key={matchday.id} value={matchday.id}>
                {matchday.name} · {matchday.id}
              </option>
            ))}
          </select>
        </label>
        <div className="form-two">
          <label>
            Squad budget
            <input
              type="number"
              min="1"
              step="0.5"
              value={rules.startingBudget}
              onChange={(event) => updateRule('startingBudget', Number(event.target.value))}
            />
          </label>
          <label>
            Squad size
            <input
              type="number"
              min="1"
              value={rules.squadSize}
              onChange={(event) => updateRule('squadSize', Number(event.target.value))}
            />
          </label>
        </div>
        <label>
          Maximum players from one club
          <input
            type="number"
            min="1"
            value={rules.maxPlayersPerClub}
            onChange={(event) => updateRule('maxPlayersPerClub', Number(event.target.value))}
          />
        </label>
        <div className="form-two">
          <label>
            Starting XI size
            <input
              type="number"
              min="1"
              value={rules.startingXI}
              onChange={(event) => updateRule('startingXI', Number(event.target.value))}
            />
          </label>
          <div className="season-scoring-note">
            <b>Captain 2×</b>
            <span>Vice-captain 2× only if the captain plays zero minutes in the gameweek.</span>
          </div>
        </div>
        {status && (
          <div
            className={status.includes('saved') ? 'form-message success-message' : 'form-message'}
          >
            {status}
          </div>
        )}
        <button className="button" disabled={saving}>
          {saving ? 'Saving settings…' : 'Save season settings'} <Check size={15} />
        </button>
      </form>
      <form
        className="settings-form scoring-settings"
        onSubmit={(event) => void saveFootballScoring(event)}
      >
        <div>
          <h3>FPL style player scoring</h3>
          <p>
            These season rules calculate points from fixture level player statistics. GOAL API
            currently provides team level match statistics only; admins can enter missing individual
            events and defensive actions in Gameweeks &amp; Scores. Bonus points are assigned
            manually, with tied values allowed.
          </p>
        </div>
        <fieldset className="scoring-group">
          <legend>Appearance</legend>
          <p>At least one minute gives one point; reaching 60 minutes adds one more point.</p>
          <div className="form-two">
            <label>
              Appearance points
              <input
                type="number"
                step="0.5"
                value={footballScoring.appearancePoints}
                onChange={(event) =>
                  updateFootballScoring('appearancePoints', Number(event.target.value))
                }
              />
            </label>
            <label>
              Appearance minimum minutes
              <input
                type="number"
                min="0"
                value={footballScoring.appearanceMinimumMinutes}
                onChange={(event) =>
                  updateFootballScoring('appearanceMinimumMinutes', Number(event.target.value))
                }
              />
            </label>
          </div>
          <div className="form-two">
            <label>
              Minutes threshold bonus
              <input
                type="number"
                step="0.5"
                value={footballScoring.sixtyMinuteBonus}
                onChange={(event) =>
                  updateFootballScoring('sixtyMinuteBonus', Number(event.target.value))
                }
              />
            </label>
            <label>
              Threshold minutes
              <input
                type="number"
                min="0"
                value={footballScoring.sixtyMinuteThreshold}
                onChange={(event) =>
                  updateFootballScoring('sixtyMinuteThreshold', Number(event.target.value))
                }
              />
            </label>
          </div>
        </fieldset>
        <fieldset className="scoring-grid">
          <legend>Goals by position</legend>
          {(['GK', 'DEF', 'MID', 'FWD'] as Position[]).map((position) => (
            <label key={`goal-${position}`}>
              {position}
              <input
                type="number"
                step="0.5"
                value={footballScoring.goalPointsByPosition[position]}
                onChange={(event) =>
                  setFootballScoring((previous) => ({
                    ...previous,
                    goalPointsByPosition: {
                      ...previous.goalPointsByPosition,
                      [position]: Number(event.target.value),
                    },
                  }))
                }
              />
            </label>
          ))}
        </fieldset>
        <fieldset className="scoring-group">
          <legend>Assists</legend>
          <p>Points awarded for each credited assist.</p>
          <label>
            Assist points
            <input
              type="number"
              step="0.5"
              value={footballScoring.assistPoints}
              onChange={(event) =>
                updateFootballScoring('assistPoints', Number(event.target.value))
              }
            />
          </label>
        </fieldset>
        <fieldset className="scoring-group">
          <legend>Clean sheets</legend>
          <p>
            Requires the selected minimum minutes and no goals conceded while the player is on
            pitch.
          </p>
          <label>
            Minimum minutes
            <input
              type="number"
              min="0"
              value={footballScoring.cleanSheetMinimumMinutes}
              onChange={(event) =>
                updateFootballScoring('cleanSheetMinimumMinutes', Number(event.target.value))
              }
            />
          </label>
          <div className="scoring-grid">
            {(['GK', 'DEF', 'MID', 'FWD'] as Position[]).map((position) => (
              <label key={`clean-${position}`}>
                {position}
                <input
                  type="number"
                  step="0.5"
                  value={footballScoring.cleanSheetPointsByPosition[position]}
                  onChange={(event) =>
                    setFootballScoring((previous) => ({
                      ...previous,
                      cleanSheetPointsByPosition: {
                        ...previous.cleanSheetPointsByPosition,
                        [position]: Number(event.target.value),
                      },
                    }))
                  }
                />
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="scoring-group">
          <legend>Deductions</legend>
          <p>Apply these deductions for each recorded card or event.</p>
          <div className="form-two">
            <label>
              Yellow card points
              <input
                type="number"
                step="0.5"
                value={footballScoring.yellowCardPoints}
                onChange={(event) =>
                  updateFootballScoring('yellowCardPoints', Number(event.target.value))
                }
              />
            </label>
            <label>
              Red card points
              <input
                type="number"
                step="0.5"
                value={footballScoring.redCardPoints}
                onChange={(event) =>
                  updateFootballScoring('redCardPoints', Number(event.target.value))
                }
              />
            </label>
          </div>
          <div className="form-two">
            <label>
              Own goal points
              <input
                type="number"
                step="0.5"
                value={footballScoring.ownGoalPoints}
                onChange={(event) =>
                  updateFootballScoring('ownGoalPoints', Number(event.target.value))
                }
              />
            </label>
            <label>
              Penalty missed points
              <input
                type="number"
                step="0.5"
                value={footballScoring.penaltyMissedPoints}
                onChange={(event) =>
                  updateFootballScoring('penaltyMissedPoints', Number(event.target.value))
                }
              />
            </label>
          </div>
        </fieldset>
        <fieldset className="scoring-group">
          <legend>Goalkeeper statistics</legend>
          <p>Save points use floor division and apply to goalkeepers only.</p>
          <div className="form-two">
            <label>
              Points per every {footballScoring.goalkeeperSavesPerPoint} saves
              <input
                type="number"
                step="0.5"
                value={footballScoring.goalkeeperSavePoints}
                onChange={(event) =>
                  updateFootballScoring('goalkeeperSavePoints', Number(event.target.value))
                }
              />
            </label>
            <label>
              Penalty save points
              <input
                type="number"
                step="0.5"
                value={footballScoring.penaltySavePoints}
                onChange={(event) =>
                  updateFootballScoring('penaltySavePoints', Number(event.target.value))
                }
              />
            </label>
          </div>
          <label>
            Saves required per award
            <input
              type="number"
              min="1"
              value={footballScoring.goalkeeperSavesPerPoint}
              onChange={(event) =>
                updateFootballScoring('goalkeeperSavesPerPoint', Number(event.target.value))
              }
            />
          </label>
        </fieldset>
        <fieldset className="scoring-group">
          <legend>Goals conceded</legend>
          <p>
            Apply only to goalkeepers and defenders, using goals conceded while that player was on
            the pitch.
          </p>
          <div className="form-two">
            <label>
              Goals conceded per deduction
              <input
                type="number"
                min="1"
                value={footballScoring.goalsConcededPerDeduction}
                onChange={(event) =>
                  updateFootballScoring('goalsConcededPerDeduction', Number(event.target.value))
                }
              />
            </label>
            <label>
              Points per deduction
              <input
                type="number"
                step="0.5"
                value={footballScoring.goalsConcededPoints}
                onChange={(event) =>
                  updateFootballScoring('goalsConcededPoints', Number(event.target.value))
                }
              />
            </label>
          </div>
        </fieldset>
        <fieldset className="scoring-group">
          <legend>Defensive contributions</legend>
          <p>
            One award per match: defenders use CBIT; midfielders and forwards use CBIRT (CBIT plus
            ball recoveries). Goalkeepers are excluded.
          </p>
          <div className="scoring-grid">
            {(['DEF', 'MID', 'FWD'] as const).map((position) => (
              <label key={`defcon-${position}`}>
                {position} threshold
                <input
                  type="number"
                  min="1"
                  value={footballScoring.defensiveContributionThresholds[position]}
                  onChange={(event) =>
                    setFootballScoring((previous) => ({
                      ...previous,
                      defensiveContributionThresholds: {
                        ...previous.defensiveContributionThresholds,
                        [position]: Number(event.target.value),
                      },
                    }))
                  }
                />
              </label>
            ))}
            <label>
              Points awarded
              <input
                type="number"
                step="0.5"
                value={footballScoring.defensiveContributionPoints}
                onChange={(event) =>
                  updateFootballScoring('defensiveContributionPoints', Number(event.target.value))
                }
              />
            </label>
          </div>
        </fieldset>
        <fieldset className="scoring-group">
          <legend>Manual bonus points</legend>
          <p>
            Bonus points are entered per fixture; multiple players may share the same value for
            ties.
          </p>
          <div className="scoring-grid">
            {(['first', 'second', 'third'] as const).map((rank) => (
              <label key={rank}>
                {rank[0].toUpperCase() + rank.slice(1)} position
                <input
                  type="number"
                  min="0"
                  max="3"
                  value={footballScoring.bonusPointsByRank[rank]}
                  onChange={(event) =>
                    setFootballScoring((previous) => ({
                      ...previous,
                      bonusPointsByRank: {
                        ...previous.bonusPointsByRank,
                        [rank]: Number(event.target.value),
                      },
                    }))
                  }
                />
              </label>
            ))}
          </div>
        </fieldset>
        <button className="button" disabled={saving}>
          {saving ? 'Saving…' : 'Save scoring rules'} <Check size={15} />
        </button>
      </form>
    </section>
  );
}
