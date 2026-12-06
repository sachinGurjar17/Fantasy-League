import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ChevronRight } from 'lucide-react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { DEFAULT_RULES } from '../types';
import { Session } from '../app/model';
import { FixturesSection } from '../components/FixturesSection';

export function Home({ session }: { session: Session }) {
  const [maxPlayersPerClub, setMaxPlayersPerClub] = useState<number | null>(
    db ? null : DEFAULT_RULES.maxPlayersPerClub,
  );

  useEffect(() => {
    if (!db) return;
    getDoc(doc(db, 'config', 'season'))
      .then((snapshot) => {
        const value = snapshot.data()?.maxPlayersPerClub;
        setMaxPlayersPerClub(
          typeof value === 'number' && value > 0 ? value : DEFAULT_RULES.maxPlayersPerClub,
        );
      })
      .catch((error) => {
        console.error('Could not load the club selection limit', error);
        setMaxPlayersPerClub(null);
      });
  }, []);

  return (
    <>
      <section className="hero">
        <div className="hero-glow" />
        <div className="hero-copy">
          <div className="eyebrow">
            <span className="live-dot" /> INDIAN SUPER LEAGUE <span className="eyebrow-rule" />{' '}
            FANTASY FOOTBALL
          </div>
          <h1>
            Make every
            <br />
            <em className="hero-highlight">moment</em> count.
          </h1>
          <p>Pick your squad. Back your instincts. See how your season stacks up.</p>
          <div className="hero-buttons">
            <Link className="button" to={session.user ? '/squad' : '/register'}>
              {session.user ? 'Build your squad' : 'Create your team'} <ArrowRight size={17} />
            </Link>
            <Link to={session.user ? '/rules' : '#how-to-play'} className="text-link">
              How to play <ChevronRight size={16} />
            </Link>
          </div>
        </div>
        <div className="hero-art">
          <div className="hero-photo-frame">
            <img
              className="hero-isl-poster"
              src="/images/isl/isl2.jpeg"
              alt="ISL players in their club kits beneath league branding"
            />
            <div className="hero-photo-caption">
              <span>THE INDIAN SUPER LEAGUE</span>
              <strong>
                Make your
                <br />
                gameweek count.
              </strong>
            </div>
          </div>
          <div className="float-score">
            <span>YOUR NEXT MOVE</span>
            <b>Pick your XI</b>
            <small>Back your captain</small>
          </div>
          <div className="float-ball">ISL</div>
        </div>
      </section>
      <FixturesSection className="container" />
      <section className="container how-to-play" id="how-to-play">
        <div className="how-to-heading">
          <div>
            <div className="eyebrow">HOW TO PLAY</div>
            <h2>Your ISL fantasy season in three steps.</h2>
            <p>Pick your squad, set your line-up and follow every gameweek.</p>
          </div>
          {!session.user && (
            <Link className="button" to="/register">
              Create your team <ArrowRight size={16} />
            </Link>
          )}
        </div>
        <div className="how-to-grid">
          <article className="how-to-card">
            <span>01 · BUILD</span>
            <h3>Choose your squad</h3>
            <p>
              Select ISL players within the fantasy budget.{' '}
              {maxPlayersPerClub
                ? `Choose no more than ${maxPlayersPerClub} from one club.`
                : 'Follow the per-club limit shown in the squad picker.'}
            </p>
          </article>
          <article className="how-to-card">
            <span>02 · PICK</span>
            <h3>Set your starting XI</h3>
            <p>Choose your starters and set the players on your bench.</p>
          </article>
          <article className="how-to-card">
            <span>03 · PLAY</span>
            <h3>Back your captain</h3>
            <p>Choose your captain and vice-captain, then save before the deadline.</p>
          </article>
        </div>
      </section>
    </>
  );
}
