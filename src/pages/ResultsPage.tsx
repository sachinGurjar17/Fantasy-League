import { useEffect, useState } from 'react';
import { Check, Target } from 'lucide-react';
import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { type Squad } from '../types';
import { calculateSeasonRows } from '../lib/fantasyScoring';
import { normalizeSeasonRules, snapshotRules } from '../lib/seasonConfig';
import { PageTitle } from '../components/PageTitle';
import { LeaderboardTable } from '../components/LeaderboardTable';

export function Results() {
  const [rows, setRows] = useState<
    Array<{
      uid: string;
      username: string;
      points: number;
      squadSize: number;
      transferDeduction?: number;
    }>
  >([]);
  const [matchday, setMatchday] = useState<{ name: string; published: string } | null>(null);
  const [loading, setLoading] = useState(Boolean(db));
  const [error, setError] = useState('');
  useEffect(() => {
    if (!db) return;
    const firestore = db;
    let live = true;
    setLoading(true);
    const load = async () => {
      try {
        const [matchdaySnap, squadSnap, configSnap] = await Promise.all([
          getDocs(query(collection(firestore, 'matchdays'), where('status', '==', 'published'))),
          getDocs(query(collection(firestore, 'squads'), where('published', '==', true))),
          getDoc(doc(firestore, 'config', 'season')),
        ]);
        if (!matchdaySnap.size) {
          if (live) {
            setRows([]);
            setMatchday(null);
          }
          return;
        }
        const sortedPublished = [...matchdaySnap.docs].sort(
          (a, b) => Number(b.data().number ?? 0) - Number(a.data().number ?? 0),
        );
        const md = sortedPublished[0];
        const [scores, transfers, ...snapshotResults] = await Promise.all([
          getDocs(collection(firestore, 'matchdays', md.id, 'scores')),
          getDocs(collection(firestore, 'matchdays', md.id, 'transfers')),
          ...sortedPublished.map(async (publishedMd) => ({
            id: publishedMd.id,
            number: Number(publishedMd.data().number ?? 0),
            docs: (await getDocs(collection(firestore, 'matchdays', publishedMd.id, 'squads'))).docs,
          })),
        ]);
        const scoreMap: Record<
          string,
          { points: number; played: boolean; position?: 'GK' | 'DEF' | 'MID' | 'FWD' }
        > = {};
        scores.docs.forEach((d) => {
          const v = d.data();
          if (typeof v.points === 'number' && typeof v.played === 'boolean')
            scoreMap[d.id] = {
              points: v.points,
              played: v.played,
              ...(v.positionAtGameweek ? { position: v.positionAtGameweek } : {}),
            };
        });
        if (!Object.keys(scoreMap).length) {
          if (live) {
            setRows([]);
            setMatchday(null);
          }
          return;
        }
        const cfg = configSnap.data() ?? {};
        const rules = normalizeSeasonRules(cfg);
        const rulesByMatchday = {
          [md.id]: snapshotRules(md.data().rulesSnapshot, rules),
        };
        const matchdayNumbers = Object.fromEntries(
          snapshotResults.map((item) => [item.id, item.number]),
        );
        const squadsByMatchday = Object.fromEntries(
          snapshotResults.map((item) => [
            item.id,
            Object.fromEntries(
              item.docs
                .filter((d) => d.data().published === true && Array.isArray(d.data().playerIds))
                .map((d) => [d.id, d.data() as Squad]),
            ),
          ]),
        );
        const deductionsByMatchday: Record<string, Record<string, number>> = {
          [md.id]: Object.fromEntries(
            transfers.docs
              .filter((d) => typeof d.data().pointsDeduction === 'number' && d.data().pointsDeduction > 0)
              .map((d) => [d.id, Number(d.data().pointsDeduction)]),
          ),
        };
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
        const calculated = calculateSeasonRows(
          squads,
          { [md.id]: scoreMap },
          rules,
          rulesByMatchday,
          {
            squadsByMatchday,
            deductionsByMatchday,
            matchdayNumbers,
            initialMatchdayNumberByUid,
          },
        )
          .filter((r) => md.id in r.matchdays)
          .map((r) => ({
            uid: r.uid,
            username: r.username,
            points: r.matchdays[md.id] ?? 0,
            squadSize: r.squadSize,
            transferDeduction: r.deductionsByMatchday[md.id] ?? 0,
          }));
        if (live) {
          setRows(calculated);
          setMatchday({
            name: String(md.data().name ?? `Gameweek ${md.data().number}`),
            published:
              md
                .data()
                .publishedAt?.toDate?.()
                .toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) ??
              'Published',
          });
        }
      } catch (e) {
        console.error('Could not calculate gameweek results', e);
        if (live) setError('Could not load published gameweek results.');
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
        eyebrow="PUBLISHED MATCHDAY RESULTS"
        title="The points are in."
        desc="Fantasy totals are derived in your browser from published player scores and saved squads."
      />
      {matchday ? (
        <div className="results-photo-strip">
          <img src="/images/isl/isl4.jpeg" alt="ISL champions celebrate with their trophy" />
          <div className="results-photo-shade" />
          <div className="results-photo-copy">
            <div>
              <span className="pill">
                <Check size={13} /> PUBLISHED
              </span>
              <h2>{matchday.name}</h2>
            </div>
            <span>{loading ? 'Calculating…' : matchday.published}</span>
          </div>
        </div>
      ) : null}
      {error ? (
        <div className="empty-data-state" role="status">
          {error}
        </div>
      ) : rows.length ? (
        <LeaderboardTable rows={rows} />
      ) : !loading ? (
        <div className="empty-data-state" role="status">
          No published gameweek results are available yet.
        </div>
      ) : null}
      <div className="result-info">
        <Target size={18} />
        <p>
          <b>How the scores work</b>
          <br />
          Each player has a published base score. Eligible bench players replace starters who play
          zero minutes while keeping a valid formation. Captain and vice-captain multipliers are
          applied in the browser; the vice-captain scores 2× only when the captain plays zero
          minutes. Any extra transfer deductions (−4 points per transfer beyond your free
          allowance) are subtracted from your gameweek total. These totals are not
          server-authoritative and are never stored as rankings.
        </p>
      </div>
    </div>
  );
}
