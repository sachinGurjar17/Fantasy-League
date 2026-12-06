import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { type Squad } from '../types';
import { calculateSeasonRows, type BaseScore } from '../lib/fantasyScoring';
import { normalizeSeasonRules, snapshotRules } from '../lib/seasonConfig';
import { PageTitle } from '../components/PageTitle';
import { LeaderboardTable } from '../components/LeaderboardTable';

export function Leaderboard() {
  const [rows, setRows] = useState<
    Array<{
      uid: string;
      username: string;
      points: number;
      squadSize: number;
      transferDeduction?: number;
    }>
  >([]);
  const [loading, setLoading] = useState(Boolean(db));
  const [error, setError] = useState('');
  useEffect(() => {
    if (!db) return;
    const firestore = db;
    let live = true;
    setLoading(true);
    const load = async () => {
      try {
        const [squadSnap, matchdaySnap, configSnap] = await Promise.all([
          getDocs(query(collection(firestore, 'squads'), where('published', '==', true))),
          getDocs(query(collection(firestore, 'matchdays'), where('status', '==', 'published'))),
          getDoc(doc(firestore, 'config', 'season')),
        ]);
        const seasonRules = normalizeSeasonRules(configSnap.data() ?? {});
        const rulesByMatchday = Object.fromEntries(
          matchdaySnap.docs.map((matchday) => [
            matchday.id,
            snapshotRules(matchday.data().rulesSnapshot, seasonRules),
          ]),
        );
        const matchdayNumbers = Object.fromEntries(
          matchdaySnap.docs.map((matchday) => [
            matchday.id,
            Number(matchday.data().number ?? 0),
          ]),
        );
        const matchdayData = await Promise.all(
          matchdaySnap.docs.map(async (md) => {
            const [scores, snapshots, transfers] = await Promise.all([
              getDocs(collection(firestore, 'matchdays', md.id, 'scores')),
              getDocs(collection(firestore, 'matchdays', md.id, 'squads')),
              getDocs(collection(firestore, 'matchdays', md.id, 'transfers')),
            ]);
            const byPlayer: Record<string, BaseScore> = {};
            scores.docs.forEach((d) => {
              const v = d.data();
              if (typeof v.points === 'number' && typeof v.played === 'boolean')
                byPlayer[d.id] = {
                  points: v.points,
                  played: v.played,
                  ...(v.positionAtGameweek ? { position: v.positionAtGameweek } : {}),
                };
            });
            const squadByUid: Record<string, Squad> = {};
            snapshots.docs.forEach((d) => {
              const v = d.data();
              if (v.published === true && Array.isArray(v.playerIds)) {
                squadByUid[d.id] = v as Squad;
              }
            });
            const deductionByUid: Record<string, number> = {};
            transfers.docs.forEach((d) => {
              const v = d.data();
              if (typeof v.pointsDeduction === 'number' && v.pointsDeduction > 0) {
                deductionByUid[d.id] = v.pointsDeduction;
              }
            });
            return { id: md.id, byPlayer, squadByUid, deductionByUid };
          }),
        );
        const scoreMap = Object.fromEntries(matchdayData.map((m) => [m.id, m.byPlayer]));
        if (!matchdayData.some((m) => Object.keys(m.byPlayer).length > 0)) {
          if (live) setRows([]);
          return;
        }
        const squadsByMatchday = Object.fromEntries(
          matchdayData.map((m) => [m.id, m.squadByUid]),
        );
        const deductionsByMatchday = Object.fromEntries(
          matchdayData.map((m) => [m.id, m.deductionByUid]),
        );
        const initialMatchdayNumberByUid: Record<string, number> = {};
        const squads = squadSnap.docs
          .map((d) => {
            const data = d.data();
            if (typeof data.initialMatchdayNumber === 'number') {
              initialMatchdayNumberByUid[d.id] = data.initialMatchdayNumber;
            }
            return {
              uid: d.id,
              squad: data as Squad,
              username: String(data.username ?? '').trim(),
            };
          })
          .filter((squad) => squad.username);
        const result = calculateSeasonRows(
          squads,
          scoreMap,
          seasonRules,
          rulesByMatchday,
          {
            squadsByMatchday,
            deductionsByMatchday,
            matchdayNumbers,
            initialMatchdayNumberByUid,
          },
        ).map((r) => ({
          uid: r.uid,
          username: r.username,
          points: r.points,
          squadSize: r.squadSize,
          transferDeduction: r.transferDeduction,
        }));
        if (live) setRows(result);
      } catch (e) {
        console.error('Could not calculate public leaderboard', e);
        if (live) setError('Could not load published leaderboard data.');
      } finally {
        if (live) setLoading(false);
      }
    };
    void load();
    return () => {
      live = false;
    };
  }, []);
  return (
    <div className="container page">
      <PageTitle
        eyebrow="THE SEASON TABLE"
        title="Every point has a place."
        desc="Season totals are calculated in your browser from published player scores and public squads. They are not server-authoritative."
      />
      <div className="league-photo-strip leaderboard-photo">
        <img
          src="/images/isl/isl3.jpeg"
          alt="Players celebrate a goal in an Indian Super League match"
        />
        <div>
          <span>ONE LEAGUE · EVERY FAN</span>
          <strong>Chase the top of the table.</strong>
        </div>
      </div>
      <div className="leaderboard-layout">
        <div className="leaderboard-main">
          <div className="leader-controls">
            <span className="pill">PUBLISHED SCORES</span>
            <span className="muted">
              {loading ? 'Calculating from published data…' : 'Calculated from published data'}
            </span>
          </div>
          {error ? (
            <div className="empty-data-state" role="status">
              {error}
            </div>
          ) : rows.length ? (
            <LeaderboardTable rows={rows} />
          ) : !loading ? (
            <div className="empty-data-state" role="status">
              No published scores and squads are available yet.
            </div>
          ) : null}
          <p className="table-note">
            Rankings update when published scores or public squads change. Totals are display-only
            and are not written to Firestore.
          </p>
        </div>
        <aside className="leader-aside">
          <div className="side-panel spotlight">
            <div className="eyebrow">YOUR SEASON</div>
            <h3>Your name belongs up here.</h3>
            <p>Pick your squad and start building your place on the table.</p>
            <Link className="button full" to="/register">
              Join the league <ArrowRight size={15} />
            </Link>
          </div>
          <div className="side-panel">
            <div className="eyebrow">HOW SCORING WORKS</div>
            <h3>Simple by design.</h3>
            <p>
              Matchday points come from published player scores. Captains score 2×, and the
              vice-captain scores 2× only if the captain plays zero minutes. Eligible bench players
              automatically replace starters who do not play, and extra transfer deductions (−4 pts)
              are applied per gameweek.
            </p>
            <Link className="text-link" to="/rules">
              Full scoring rules <ArrowRight size={15} />
            </Link>
          </div>
          <div className="trophy-mini-card">
            <img src="/images/isl/isl8.jpeg" alt="The Indian Super League trophy" />
            <div>
              <span>THE PRIZE</span>
              <strong>Make every point count.</strong>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
