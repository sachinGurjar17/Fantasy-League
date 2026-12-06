import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Shield, User } from 'lucide-react';
import { firebaseConfigured } from '../firebase';
import type { Session } from '../app/model';

type ProtectedProps = { session: Session; children: ReactNode; admin?: boolean };

export function Protected({ session, children, admin = false }: ProtectedProps) {
  if (!firebaseConfigured) {
    return (
      <div className="container page">
        <div className="notice">
          <Shield />
          Firebase setup required
          <span>This area requires a configured Firebase project and a signed-in account.</span>
          <Link to="/login" className="button">
            Go to login
          </Link>
        </div>
      </div>
    );
  }
  if (!session.user) {
    return (
      <div className="container page">
        <div className="notice">
          <User />
          Sign in to continue<span>Your team and account pages are private.</span>
          <Link to="/login" className="button">
            Log in
          </Link>
        </div>
      </div>
    );
  }
  if (admin && session.profile?.role !== 'admin') {
    return (
      <div className="container page">
        <div className="notice">
          <Shield />
          Admin access required
          <span>An administrator must add your UID to the trusted Firebase admins allowlist.</span>
          <Link to="/" className="button secondary">
            Back home
          </Link>
        </div>
      </div>
    );
  }
  return children;
}
