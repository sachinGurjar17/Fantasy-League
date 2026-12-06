import { useState, type ReactNode } from 'react';
import { LogOut, Menu, X } from 'lucide-react';
import { Link, NavLink } from 'react-router-dom';
import { signOut } from 'firebase/auth';
import { auth } from '../../firebase';
import type { Session } from '../../app/model';

type AppShellProps = { session: Session; children: ReactNode };

export function AppShell({ session, children }: AppShellProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = () => setMenuOpen(false);

  return (
    <div className="app">
      <header className={session.user ? 'topbar' : 'topbar guest-topbar'}>
        <Link to="/" className="brand" onClick={closeMenu}>
          <img className="brand-mark" src="/images/isl/isl1.jpeg" alt="Indian Super League logo" />
          <span>
            TOUCHLINE<span className="brand-sub">ISL FANTASY</span>
          </span>
        </Link>
        {session.user && (
          <nav className={menuOpen ? 'nav open' : 'nav'} aria-label="Main navigation">
            <NavLink to="/players" onClick={closeMenu}>
              Players
            </NavLink>
            <NavLink to="/squad" onClick={closeMenu}>
              Pick team
            </NavLink>
            <NavLink to="/leaderboard" onClick={closeMenu}>
              Leaderboard
            </NavLink>
            <NavLink to="/results" onClick={closeMenu}>
              Results
            </NavLink>
            <NavLink to="/rules" onClick={closeMenu}>
              How to play
            </NavLink>
            {session.profile?.role === 'admin' && (
              <NavLink to="/admin" onClick={closeMenu}>
                Admin
              </NavLink>
            )}
          </nav>
        )}
        <div className="header-actions">
          {session.user ? (
            <>
              <Link className="user-chip" to="/team">
                <span className="avatar tiny">
                  {(session.profile?.username ?? 'ME').slice(0, 2).toUpperCase()}
                </span>
                <span>{session.profile?.username ?? 'My team'}</span>
              </Link>
              <button
                className="icon-btn"
                aria-label="Log out"
                onClick={() => auth && signOut(auth)}
              >
                <LogOut size={17} />
              </button>
            </>
          ) : (
            <>
              <Link className="button small secondary" to="/login">
                Log in
              </Link>
              <Link className="button small" to="/register">
                Join
              </Link>
            </>
          )}
          {session.user && (
            <button
              className="icon-btn mobile-menu"
              aria-label={menuOpen ? 'Close navigation' : 'Open navigation'}
              onClick={() => setMenuOpen((open) => !open)}
            >
              {menuOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          )}
        </div>
      </header>
      <main>{children}</main>
      <footer>
        <Link to="/" className="brand footer-brand">
          <img className="brand-mark" src="/images/isl/isl1.jpeg" alt="Indian Super League logo" />{' '}
          TOUCHLINE
        </Link>
        <span>Independent ISL fantasy game</span>
        <span>
          Built for the love of the game <span className="green">♥</span>
        </span>
      </footer>
    </div>
  );
}
