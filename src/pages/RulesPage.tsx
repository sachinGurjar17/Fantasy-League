import { useEffect, useState } from 'react';
import { CircleHelp } from 'lucide-react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { DEFAULT_RULES, type Position, type Rules } from '../types';
import { normalizeSeasonRules } from '../lib/seasonConfig';
import { PageTitle } from '../components/PageTitle';

const positionLabels: Record<Position, string> = {
  GK: 'goalkeepers',
  DEF: 'defenders',
  MID: 'midfielders',
  FWD: 'forwards',
};

export function RulesPage() {
  const [rules, setRules] = useState<Rules>(DEFAULT_RULES);
  const [loading, setLoading] = useState(Boolean(db));
  const [configured, setConfigured] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!db) return;
    let active = true;
    getDoc(doc(db, 'config', 'season'))
      .then((snapshot) => {
        if (!active) return;
        if (snapshot.exists()) {
          const config = snapshot.data();
          setRules(normalizeSeasonRules(config));
          setConfigured(true);
        }
      })
      .catch((loadError) => {
        console.error('Could not load season rules', loadError);
        if (active) setError('Could not load the configured league rules.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const rosterRequirements = (Object.entries(rules.positionLimits) as [Position, number][])
    .map(([position, count]) => `${count} ${positionLabels[position]}`)
    .join(', ');

  return (
    <div className="container page">
      <PageTitle
        eyebrow="THE RULEBOOK"
        title="Know the game."
        desc="The squad rules and scoring settings used for this league."
      />
      <div className="league-photo-strip rules-photo">
        <img src="/images/isl/isl5.jpeg" alt="ISL players gathered around the league trophy" />
        <div>
          <span>YOUR ISL SEASON STARTS HERE</span>
          <strong>Pick smart. Back your team.</strong>
        </div>
      </div>
      {loading ? (
        <div className="empty-data-state" role="status">
          Loading league rules…
        </div>
      ) : error ? (
        <div className="empty-data-state" role="status">
          {error}
        </div>
      ) : (
        <>
          {!configured && (
            <p className="table-note">
              League settings are not configured yet; these are the app’s default rules.
            </p>
          )}
          <div className="rules-layout">
            <div className="rules-card">
              <span className="rule-index">01</span>
              <h3>Build your squad</h3>
              <p>
                Choose {rules.squadSize} players within a {rules.startingBudget} credit budget. Your
                squad needs {rosterRequirements}. Pick no more than {rules.maxPlayersPerClub} from
                any one club. Player prices are set by the administrator.
              </p>
              <div className="rule-stat-grid">
                <b>
                  {rules.startingBudget} <small>CREDITS</small>
                </b>
                <b>
                  {rules.squadSize} <small>PLAYERS</small>
                </b>
              </div>
            </div>
            <div className="rules-card">
              <span className="rule-index">02</span>
              <h3>Pick your starting XI</h3>
              <p>
                Choose {rules.startingXI} players in a valid formation: one goalkeeper, three to
                five defenders, two to five midfielders and one to three forwards. Your remaining{' '}
                {Math.max(0, rules.squadSize - rules.startingXI)} players are on the bench,
                including one reserve goalkeeper. If a starter does not play, eligible substitutes
                enter in bench order while preserving a valid formation.
              </p>
            </div>
            <div className="rules-card">
              <span className="rule-index">03</span>
              <h3>Choose your leaders</h3>
              <p>
                Your captain must be in the starting XI and scores {rules.captainMultiplier}× their
                base points. Your vice-captain scores {rules.viceCaptainMultiplier}× only if your
                captain plays zero minutes in the gameweek. They must be different players.
              </p>
            </div>
            <div className="rules-card">
              <span className="rule-index">04</span>
              <h3>Follow the gameweek</h3>
              <p>
                Administrators enter or correct player statistics for each fixture, calculate
                gameweek points, review the breakdowns and publish the results. Teams lock at the
                published gameweek deadline.
              </p>
            </div>
            <div className="rules-card">
              <span className="rule-index">05</span>
              <h3>Manage your transfers</h3>
              <p>
                You receive 1 free transfer per gameweek, and unused free transfers roll over up to
                a maximum of 5. Every transfer beyond your free allowance deducts 4 points from that
                gameweek’s total score. Replacements must match the outgoing player’s position and
                follow budget and club limits.
              </p>
            </div>
          </div>
          <div className="rule-note">
            <CircleHelp size={17} />
            <span>
              <b>Individual match data is reviewed by admins.</b> GOAL API provides team match
              statistics, so player events and defensive actions are entered manually where no
              supported player-stat feed is available.
            </span>
          </div>
        </>
      )}
    </div>
  );
}
