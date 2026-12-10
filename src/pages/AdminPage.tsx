import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  ChevronRight,
  Database,
  Flag,
  LayoutDashboard,
  Settings,
  Shield,
  Users,
  X,
} from 'lucide-react';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '../firebase';
import { uniquePlayers } from '../lib/playerIdentity';
import type { Player, Position } from '../types';
import type { MatchdayRow } from '../app/admin-types';
import { PageTitle } from '../components/PageTitle';
import { AdminMatchdays } from '../components/admin/AdminMatchdays';
import { AdminPlayers } from '../components/admin/AdminPlayers';
import { AdminScores } from '../components/admin/AdminScores';
import { AdminDataSync } from '../components/admin/AdminDataSync';
import { AdminTransfers } from '../components/admin/AdminTransfers';
import { SettingsPanel } from '../components/admin/SettingsPanel';

type AdminTab = 'overview' | 'players' | 'matchdays' | 'transfers' | 'sync' | 'rules';
const tabs: Array<{ key: AdminTab; label: string; icon: typeof LayoutDashboard }> = [
  { key: 'overview', label: 'Overview', icon: LayoutDashboard },
  { key: 'players', label: 'Players', icon: Users },
  { key: 'matchdays', label: 'Gameweeks & scores', icon: Flag },
  { key: 'transfers', label: 'Transfers & FTs', icon: ArrowLeftRight },
  { key: 'sync', label: 'API data sync', icon: Database },
  { key: 'rules', label: 'Game settings', icon: Settings },
];

function toPlayer(id: string, value: Record<string, unknown>): Player {
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  const price = Number(value.price);
  const hasPrice = Number.isFinite(price) && price > 0;
  const sourcePosition = String(value.position ?? '');
  const hasPosition = ['GK', 'DEF', 'MID', 'FWD'].includes(sourcePosition);
  const goalApi =
    value.goalApi && typeof value.goalApi === 'object' && !Array.isArray(value.goalApi)
      ? (value.goalApi as Record<string, unknown>)
      : {};
  const imageUrl =
    typeof value.imageUrl === 'string' && value.imageUrl.trim()
      ? value.imageUrl.trim()
      : typeof goalApi.imageUrl === 'string'
        ? goalApi.imageUrl.trim()
        : undefined;
  const aggregateStatistics =
    goalApi.aggregateStatistics &&
    typeof goalApi.aggregateStatistics === 'object' &&
    !Array.isArray(goalApi.aggregateStatistics)
      ? (goalApi.aggregateStatistics as Record<string, unknown>)
      : undefined;
  return {
    id,
    name,
    club: String(value.club ?? ''),
    position: (hasPosition ? sourcePosition : 'MID') as Position,
    positionMissing: !hasPosition,
    price: hasPrice ? price : 0,
    active: value.active === true,
    imageUrl: typeof imageUrl === 'string' ? imageUrl : undefined,
    goalApiId:
      typeof value.goalApiId === 'string'
        ? value.goalApiId
        : typeof goalApi.id === 'string'
          ? goalApi.id
          : undefined,
    officialIslId: typeof value.officialIslId === 'string' ? value.officialIslId : undefined,
    apiFootballId: typeof value.apiFootballId === 'string' ? value.apiFootballId : undefined,
    aggregateStatistics,
    priceSource:
      value.priceSource === 'manual' ||
      value.priceSource === 'estimated' ||
      value.priceSource === 'unset'
        ? value.priceSource
        : undefined,
    source:
      value.source === 'goal-api'
        ? 'goal-api'
        : value.source === 'api-football'
          ? 'api-football'
          : value.source === 'indian-super-league'
            ? 'indian-super-league'
            : 'manual',
    fantasyPriceSet: hasPrice && value.fantasyPriceSet !== false,
    needsReview: value.needsReview === true,
    reviewReasons: Array.isArray(value.reviewReasons)
      ? value.reviewReasons.filter((reason): reason is string => typeof reason === 'string')
      : [],
    manualOverrideFields: Array.isArray(value.manualOverrideFields)
      ? value.manualOverrideFields.filter((field): field is string => typeof field === 'string')
      : [],
    avatar: name
      .split(' ')
      .map((part) => part[0])
      .join('')
      .slice(0, 2),
  };
}

export function AdminPage() {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [playersList, setPlayersList] = useState<Player[]>([]);
  const [matchdays, setMatchdays] = useState<MatchdayRow[]>([]);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(Boolean(db));

  useEffect(() => {
    if (!db) return;

    let active = true;
    const firestore = db;
    async function loadAdminData() {
      setLoading(true);
      try {
        const [matchdaySnapshot, playerSnapshot] = await Promise.all([
          getDocs(collection(firestore, 'matchdays')),
          getDocs(collection(firestore, 'players')),
        ]);
        if (!active) return;
        const matchdayRows = matchdaySnapshot.docs
          .map((document) => {
            const value = document.data();
            return {
              id: document.id,
              number: Number(value.number ?? 0),
              name: String(value.name ?? document.id),
              status: String(value.status ?? 'draft'),
              season: typeof value.season === 'string' ? value.season : undefined,
              autoGenerated: value.autoGenerated === true,
              freeTransfersGranted: value.freeTransfersGranted === true,
              deadlineIso: value.deadline?.toDate?.()?.toISOString?.() ?? undefined,
              startAtIso: value.startAt?.toDate?.()?.toISOString?.() ?? undefined,
              endAtIso: value.endAt?.toDate?.()?.toISOString?.() ?? undefined,
              published:
                value.publishedAt?.toDate?.().toLocaleDateString('en-GB', {
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                }) ?? '—',
            };
          })
          .sort((a, b) => a.number - b.number);
        setMatchdays(matchdayRows);
        setPlayersList(
          uniquePlayers(
            playerSnapshot.docs.map((document) => toPlayer(document.id, document.data())),
          ),
        );
      } catch (error) {
        console.error('Could not load the admin workspace', error);
        setNotice('Could not load players or gameweeks. Check Firestore access and try again.');
      } finally {
        if (active) setLoading(false);
      }
    }
    void loadAdminData();
    return () => {
      active = false;
    };
  }, []);

  const latestPublished = useMemo(
    () => [...matchdays].reverse().find((matchday) => matchday.status === 'published'),
    [matchdays],
  );
  const draftCount = matchdays.filter((matchday) => matchday.status === 'draft').length;

  return (
    <div className="container page admin-page">
      <PageTitle
        eyebrow="ADMINISTRATION · AUTHORIZED ACCESS"
        title="League operations"
        desc="Maintain the player market, prepare gameweeks, enter scores and publish verified results."
        action={
          <span className="admin-badge">
            <Shield size={14} /> ADMIN
          </span>
        }
      />
      <div className="admin-layout">
        <aside className="admin-nav" aria-label="Admin sections">
          {tabs.map(({ key, label, icon: Icon }) => (
            <button key={key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>
              <Icon size={16} />
              {label}
              <ChevronRight size={14} />
            </button>
          ))}
        </aside>
        <div className="admin-main">
          {notice && (
            <div className="success-message admin-notice">
              {notice}
              <button aria-label="Dismiss message" onClick={() => setNotice('')}>
                <X size={14} />
              </button>
            </div>
          )}
          {loading && <div className="admin-loading">Loading players and gameweeks…</div>}
          {tab === 'overview' && !loading && (
            <>
              <div className="admin-welcome">
                <div className="eyebrow">SEASON WORKSPACE</div>
                <h2>Matchday control</h2>
                <p>Manage the player market and keep each gameweek accurate before publishing.</p>
              </div>
              <div className="admin-metrics">
                <div>
                  <span>ACTIVE PLAYERS</span>
                  <b>{playersList.filter((player) => player.active).length}</b>
                </div>
                <div>
                  <span>MATCHDAYS</span>
                  <b>{matchdays.length}</b>
                </div>
                <div>
                  <span>LAST PUBLISHED</span>
                  <b className="metric-date">{latestPublished?.published ?? '—'}</b>
                </div>
                <div>
                  <span>OPEN DRAFTS</span>
                  <b className="metric-pending">{draftCount}</b>
                </div>
              </div>
              <div className="admin-card">
                <div className="card-heading">
                  <div>
                    <h3>Gameweek overview</h3>
                    <p>Review status and open the score editor when results are ready.</p>
                  </div>
                  <button className="button small" onClick={() => setTab('matchdays')}>
                    Manage scores <ArrowRight size={14} />
                  </button>
                </div>
                <AdminMatchdays rows={matchdays} />
              </div>
              <div className="admin-shortcuts">
                <button onClick={() => setTab('players')}>
                  <Users size={18} />
                  <span>
                    <strong>Player market</strong>
                    <small>Add players, update clubs, positions and prices.</small>
                  </span>
                  <ChevronRight size={16} />
                </button>
                <button onClick={() => setTab('matchdays')}>
                  <Flag size={18} />
                  <span>
                    <strong>Gameweek scoring</strong>
                    <small>Save draft points, correct results and publish.</small>
                  </span>
                  <ChevronRight size={16} />
                </button>
                <button onClick={() => setTab('sync')}>
                  <Database size={18} />
                  <span>
                    <strong>API data sync</strong>
                    <small>
                      Preview imports, check API coverage and review automatic gameweeks.
                    </small>
                  </span>
                  <ChevronRight size={16} />
                </button>
              </div>
            </>
          )}
          {tab === 'players' && !loading && (
            <AdminPlayers
              playersList={playersList}
              setPlayersList={setPlayersList}
              setNotice={setNotice}
            />
          )}
          {tab === 'matchdays' && !loading && (
            <AdminScores
              matchdays={matchdays}
              playersList={playersList}
              setMatchdays={setMatchdays}
              setNotice={setNotice}
            />
          )}
          {tab === 'transfers' && !loading && (
            <AdminTransfers
              matchdays={matchdays}
              setMatchdays={setMatchdays}
              setNotice={setNotice}
            />
          )}
          {tab === 'sync' && !loading && <AdminDataSync />}
          {tab === 'rules' && !loading && <SettingsPanel />}
        </div>
      </div>
    </div>
  );
}
