import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { onAuthStateChanged } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { auth, db } from './firebase';
import type { Session } from './app/model';
import { AppShell } from './components/layout/AppShell';
import { Protected } from './components/Protected';
import { Home } from './pages/HomePage';
import { PlayersPage } from './pages/PlayersPage';
import { SquadBuilder } from './pages/SquadPage';
import { AuthPage } from './pages/AuthPage';
import { TeamPage } from './pages/TeamPage';
import { Leaderboard } from './pages/LeaderboardPage';
import { Results } from './pages/ResultsPage';
import { PublicTeam } from './pages/PublicTeamPage';
import { RulesPage } from './pages/RulesPage';
import { AdminPage } from './pages/AdminPage';
import { NotFound } from './pages/NotFoundPage';

function SignedInOnly({
  session,
  loading,
  children,
}: {
  session: Session;
  loading: boolean;
  children: ReactNode;
}) {
  if (loading) return null;
  if (!session.user) return <Navigate to="/" replace />;
  return children;
}

export default function App() {
  const [session, setSession] = useState<Session>({ user: null, profile: null });
  const [authLoading, setAuthLoading] = useState(Boolean(auth));

  useEffect(() => {
    if (!auth) return;
    let active = true;

    return onAuthStateChanged(auth, (user) => {
      if (!active) return;
      setAuthLoading(false);
      if (!user) {
        setSession({ user: null, profile: null });
        return;
      }
      setSession({ user, profile: null });

      if (!db) return;
      void (async () => {
        try {
          const profileSnapshot = await getDoc(doc(db, 'users', user.uid));
          let profile = profileSnapshot.exists() ? profileSnapshot.data() : null;
          const adminSnapshot = await getDoc(doc(db, 'admins', user.uid));
          if (adminSnapshot.exists() && adminSnapshot.data().enabled === true) {
            profile = { ...profile, role: 'admin' };
          }
          if (active) setSession({ user, profile });
        } catch (error) {
          console.error('Signed in, but profile data could not be loaded', error);
        }
      })();
    });
  }, []);

  return (
    <AppShell session={session}>
      <Routes>
        <Route path="/" element={<Home session={session} />} />
        <Route
          path="/login"
          element={
            session.user && session.profile ? (
              <Navigate to="/squad" replace />
            ) : (
              <AuthPage mode="login" />
            )
          }
        />
        <Route
          path="/register"
          element={
            session.user && session.profile ? (
              <Navigate to="/squad" replace />
            ) : (
              <AuthPage mode="register" />
            )
          }
        />
        <Route
          path="/players"
          element={
            <SignedInOnly session={session} loading={authLoading}>
              <PlayersPage />
            </SignedInOnly>
          }
        />
        <Route
          path="/squad"
          element={
            <SignedInOnly session={session} loading={authLoading}>
              <Protected session={session}>
                <SquadBuilder />
              </Protected>
            </SignedInOnly>
          }
        />
        <Route
          path="/team"
          element={
            <SignedInOnly session={session} loading={authLoading}>
              <Protected session={session}>
                <TeamPage session={session} />
              </Protected>
            </SignedInOnly>
          }
        />
        <Route
          path="/leaderboard"
          element={
            <SignedInOnly session={session} loading={authLoading}>
              <Leaderboard session={session} />
            </SignedInOnly>
          }
        />
        <Route
          path="/results"
          element={
            <SignedInOnly session={session} loading={authLoading}>
              <Results />
            </SignedInOnly>
          }
        />
        <Route
          path="/team/:uid"
          element={
            <SignedInOnly session={session} loading={authLoading}>
              <PublicTeam />
            </SignedInOnly>
          }
        />
        <Route
          path="/rules"
          element={
            <SignedInOnly session={session} loading={authLoading}>
              <RulesPage />
            </SignedInOnly>
          }
        />
        <Route
          path="/admin/*"
          element={
            <SignedInOnly session={session} loading={authLoading}>
              <Protected session={session} admin>
                <AdminPage />
              </Protected>
            </SignedInOnly>
          }
        />
        <Route path="*" element={session.user ? <NotFound /> : <Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}
