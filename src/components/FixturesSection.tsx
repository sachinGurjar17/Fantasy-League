import { useEffect, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '../firebase';
import { buildGameweeks, isCompletedFixture, type Gameweek } from '../lib/gameweeks';

type Fixture = {
  id: string;
  date?: string;
  status?: string;
  round?: string;
  season?: string;
  fantasyMatchdayId?: string;
  gameweekNumber?: number;
  homeTeamName?: string;
  awayTeamName?: string;
  homeBadge?: string;
  awayBadge?: string;
  homeGoals?: number;
  awayGoals?: number;
};

function fixtureKickoff(value?: string) {
  if (!value) return 'Time unavailable';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Time unavailable';
  return `${date.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })} · ${date.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`;
}

function TeamBadge({ name, image }: { name?: string; image?: string }) {
  return image ? (
    <img className="fixture-team-badge" src={image} alt="" loading="lazy" />
  ) : (
    <span className="fixture-team-badge fixture-team-initials" aria-hidden="true">
      {name?.slice(0, 2).toUpperCase() ?? 'FC'}
    </span>
  );
}

function currentGameweekIndex(gameweeks: Gameweek<Fixture>[]) {
  const now = Date.now();
  const nextIndex = gameweeks.findIndex((gameweek) =>
    gameweek.fixtures.some((fixture) => {
      if (isCompletedFixture(fixture.status)) return false;
      const kickoff = Date.parse(fixture.date!);
      const status = fixture.status?.trim().toUpperCase();
      const live = ['LIVE', 'IN_PLAY', 'INPLAY', 'HT', '1H', '2H', 'ET', 'BREAK'].includes(
        status ?? '',
      );
      return kickoff >= now - 4 * 60 * 60 * 1000 || live;
    }),
  );
  return nextIndex >= 0 ? nextIndex : Math.max(gameweeks.length - 1, 0);
}

export function FixturesSection({ className = '' }: { className?: string }) {
  const [gameweeks, setGameweeks] = useState<Gameweek<Fixture>[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(Boolean(db));
  const [error, setError] = useState(false);
  const selectedGameweek = gameweeks[selectedIndex];

  useEffect(() => {
    if (!db) return;
    let mounted = true;
    getDocs(collection(db, 'publicFixtures'))
      .then((snapshot) => {
        const fixtures = snapshot.docs
          .map((fixture) => ({ id: fixture.id, ...fixture.data() }) as Fixture)
          .filter((fixture) => Boolean(fixture.date && Number.isFinite(Date.parse(fixture.date))));
        const latestSeason = [...new Set(fixtures.map((fixture) => fixture.season).filter(Boolean))]
          .sort(
            (left, right) =>
              Number(right!.slice(0, 4)) - Number(left!.slice(0, 4)) ||
              right!.localeCompare(left!),
          )[0];
        const seasonFixtures = latestSeason
          ? fixtures.filter((fixture) => fixture.season === latestSeason)
          : fixtures;
        const weeks = buildGameweeks(seasonFixtures, latestSeason ?? '');
        if (mounted) {
          setGameweeks(weeks);
          setSelectedIndex(currentGameweekIndex(weeks));
        }
      })
      .catch((loadError) => {
        console.error('Could not load ISL gameweek fixtures', loadError);
        if (mounted) setError(true);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  function selectPreviousGameweek() {
    setSelectedIndex((index) => Math.max(0, index - 1));
  }

  function selectNextGameweek() {
    setSelectedIndex((index) => Math.min(gameweeks.length - 1, index + 1));
  }

  return (
    <section className={`upcoming-fixtures ${className}`.trim()} aria-labelledby="fixtures-title">
      <div className="upcoming-fixtures-heading">
        <div>
          <div className="eyebrow">THE ISL GAMEWEEK</div>
          <h2 id="fixtures-title">{selectedGameweek?.name ?? 'Gameweek fixtures'}</h2>
          <p>Fixtures and final scores · kick-off times use your local timezone.</p>
        </div>
        <div className="fixture-gameweek-nav" role="group" aria-label="Choose a gameweek">
          <CalendarDays className="fixture-calendar-icon" size={20} aria-hidden="true" />
          <button
            type="button"
            className="fixture-week-button"
            onClick={selectPreviousGameweek}
            disabled={loading || selectedIndex <= 0}
            aria-label="Show previous gameweek"
            title="Previous gameweek"
          >
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <span className="fixture-week-position" aria-live="polite">
            {gameweeks.length ? `${selectedIndex + 1} / ${gameweeks.length}` : '—'}
          </span>
          <button
            type="button"
            className="fixture-week-button"
            onClick={selectNextGameweek}
            disabled={loading || selectedIndex >= gameweeks.length - 1}
            aria-label="Show next gameweek"
            title="Next gameweek"
          >
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </div>
      </div>
      {loading ? (
        <p className="fixtures-empty">Loading gameweek fixtures…</p>
      ) : error ? (
        <p className="fixtures-empty">Gameweek fixtures could not be loaded.</p>
      ) : selectedGameweek?.fixtures.length ? (
        <div className="upcoming-fixtures-list">
          {selectedGameweek.fixtures.map((fixture) => (
            <article className="upcoming-fixture" key={fixture.id}>
              <time dateTime={fixture.date}>{fixtureKickoff(fixture.date)}</time>
              <div className="fixture-teams">
                <span className="fixture-team">
                  <TeamBadge name={fixture.homeTeamName} image={fixture.homeBadge} />
                  <strong>{fixture.homeTeamName ?? 'Home team'}</strong>
                </span>
                <span className="fixture-vs">
                  {typeof fixture.homeGoals === 'number' && typeof fixture.awayGoals === 'number'
                    ? `${fixture.homeGoals} – ${fixture.awayGoals}`
                    : 'VS'}
                </span>
                <span className="fixture-team fixture-team-away">
                  <TeamBadge name={fixture.awayTeamName} image={fixture.awayBadge} />
                  <strong>{fixture.awayTeamName ?? 'Away team'}</strong>
                </span>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <p className="fixtures-empty">
          No gameweek fixtures are in the schedule yet. They will appear here after a data refresh.
        </p>
      )}
    </section>
  );
}
