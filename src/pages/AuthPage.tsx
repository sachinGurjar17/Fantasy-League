import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { ArrowLeft, ArrowRight, LogIn, Star } from 'lucide-react';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';
import { doc, getDoc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { auth, db, firebaseConfigured } from '../firebase';
import {
  isValidUsername,
  normalizeUsernameInput,
  resolveLoginIdentifierToEmail,
  usernameToAuthEmail,
} from '../lib/authIdentity';

export function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const register = mode === 'register';
  const pending = (() => {
    try {
      return JSON.parse(sessionStorage.getItem('touchline-pending-signup') || '{}') as {
        username?: string;
        name?: string;
      };
    } catch {
      return {};
    }
  })();
  const [loginId, setLoginId] = useState(pending.username ?? ''),
    [password, setPassword] = useState(''),
    [username, setUsername] = useState(pending.username ?? ''),
    [name, setName] = useState(pending.name ?? ''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const completingSignedInSetup = Boolean(register && auth?.currentUser);

  const withTimeout = <T,>(promise: Promise<T>, label: string) =>
    new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(
        () =>
          reject(
            new Error(
              `${label} timed out after 20 seconds. Check your internet connection and Firebase configuration, then try again.`,
            ),
          ),
        20000,
      );
      promise.then(
        (value) => {
          window.clearTimeout(timer);
          resolve(value);
        },
        (err) => {
          window.clearTimeout(timer);
          reject(err);
        },
      );
    });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!auth || !db) {
      setError('Add Firebase settings to .env.local to enable account access.');
      return;
    }

    if (register && !isValidUsername(username)) {
      setError('Choose a username with 3–20 lowercase letters, numbers or underscores.');
      return;
    }

    setBusy(true);
    try {
      if (register) {
        const syntheticEmail = usernameToAuthEmail(username);
        let user =
          auth.currentUser &&
          (auth.currentUser.email?.toLowerCase() === syntheticEmail || completingSignedInSetup)
            ? auth.currentUser
            : null;

        if (!user) {
          try {
            user = (
              await withTimeout(
                createUserWithEmailAndPassword(auth, syntheticEmail, password),
                'Firebase Authentication',
              )
            ).user;
          } catch (err) {
            if ((err as { code?: string })?.code !== 'auth/email-already-in-use') throw err;
            // Allow resuming only if this account was just created and lacks a Firestore profile;
            // otherwise treat as a taken username and do not sign in on the registration form.
            let candidateUser;
            try {
              candidateUser = (
                await withTimeout(
                  signInWithEmailAndPassword(auth, syntheticEmail, password),
                  'Firebase Authentication',
                )
              ).user;
            } catch {
              setError('That username is already taken. Choose another one or log in instead.');
              return;
            }
            const existingCheck = await withTimeout(
              getDoc(doc(db, 'users', candidateUser.uid)),
              'Firestore profile check',
            );
            if (existingCheck.exists()) {
              await signOut(auth).catch(() => undefined);
              setError('That username is already taken. Log in instead.');
              return;
            }
            user = candidateUser;
          }
        }

        const profileEmail = user.email?.toLowerCase() || syntheticEmail;
        sessionStorage.setItem(
          'touchline-pending-signup',
          JSON.stringify({ username, name }),
        );
        const userRef = doc(db, 'users', user.uid),
          usernameRef = doc(db, 'usernames', username);
        const existingProfile = await withTimeout(getDoc(userRef), 'Firestore profile check');
        if (existingProfile.exists()) {
          if (existingProfile.data().username === username) {
            sessionStorage.removeItem('touchline-pending-signup');
            navigate('/squad');
            return;
          }
          setError(
            `This account is already set up as @${String(existingProfile.data().username ?? '')}. Log in instead.`,
          );
          return;
        }
        const existingUsername = await withTimeout(
          getDoc(usernameRef),
          'Username availability check',
        );
        if (existingUsername.exists() && existingUsername.data().uid !== user.uid) {
          setError('That username is already taken. Choose another one.');
          return;
        }
        const batch = writeBatch(db);
        if (!existingUsername.exists())
          batch.set(usernameRef, { uid: user.uid, username, createdAt: serverTimestamp() });
        batch.set(userRef, {
          username,
          displayName: name.trim(),
          email: profileEmail,
          role: 'user',
          createdAt: serverTimestamp(),
        });
        try {
          await withTimeout(batch.commit(), 'Firestore profile setup');
        } catch (err) {
          const detail = err instanceof Error ? err.message : '';
          setError(
            `Your account was created, but Firestore could not finish setting up your profile. ${detail} Fix the issue, choose your username, and submit again here; your account will be reused.`,
          );
          return;
        }
        sessionStorage.removeItem('touchline-pending-signup');
        navigate('/squad');
      } else {
        const resolvedEmail = resolveLoginIdentifierToEmail(loginId);
        if (!resolvedEmail) {
          setError(
            'Enter a valid username (3–20 letters, numbers or underscores) or a valid email address.',
          );
          return;
        }
        const credential = await withTimeout(
          signInWithEmailAndPassword(auth, resolvedEmail, password),
          'Firebase Authentication',
        );
        try {
          const profile = await withTimeout(
            getDoc(doc(db, 'users', credential.user.uid)),
            'Firestore profile check',
          );
          if (!profile.exists()) {
            const fallbackHandle = loginId.includes('@')
              ? ''
              : normalizeUsernameInput(loginId).slice(0, 20);
            sessionStorage.setItem(
              'touchline-pending-signup',
              JSON.stringify({ username: fallbackHandle }),
            );
            navigate('/register');
            return;
          }
        } catch (err) {
          setError(
            `You are signed in, but your profile could not be checked in Firestore. ${err instanceof Error ? err.message : ''}`,
          );
          return;
        }
        navigate('/');
      }
    } catch (err) {
      const code = (err as { code?: string })?.code;
      const message = err instanceof Error ? err.message : 'Could not complete sign in.';
      const friendly: Record<string, string> = {
        'auth/configuration-not-found':
          'Firebase Authentication is not configured for this project. Check the web config and enable Email/Password in Firebase Authentication.',
        'auth/operation-not-allowed':
          'Email/Password sign-in is disabled in Firebase Console → Authentication → Sign-in method (required for username sign-in).',
        'auth/network-request-failed':
          'Could not reach Firebase Authentication. Check your connection, project configuration and authorized domain.',
        'auth/email-already-in-use': 'That username is already taken. Log in instead.',
        'auth/invalid-credential': 'Username or password is incorrect.',
        'auth/too-many-requests':
          'Too many failed attempts. Please wait a few minutes before trying again.',
      };
      setError(friendly[code ?? ''] ?? message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-layout">
      <div className="auth-aside">
        <Link to="/" className="brand">
          <img className="brand-mark" src="/images/isl/isl1.jpeg" alt="Indian Super League logo" />{' '}
          TOUCHLINE
        </Link>
        <img className="auth-league-art" src="/images/isl/isl5.jpeg" alt="" />
        <div>
          <div className="eyebrow">YOUR SEASON STARTS HERE</div>
          <h2>
            Football is better
            <br />
            when <em>you’re in it.</em>
          </h2>
          <p>Build your fantasy team, follow the gameweeks and find your place on the table.</p>
        </div>
        <span className="auth-foot">Independent fan game · Not affiliated with ISL</span>
      </div>
      <div className="auth-form-wrap">
        <form className="auth-form" onSubmit={submit}>
          <Link className="back-link" to="/">
            <ArrowLeft size={15} /> Back to home
          </Link>
          <span className="round-icon auth-icon">
            {register ? <Star size={19} /> : <LogIn size={19} />}
          </span>
          <div className="eyebrow">{register ? 'JOIN THE LEAGUE' : 'GOOD TO HAVE YOU BACK'}</div>
          <h1>{register ? 'Create your team.' : 'Welcome back.'}</h1>
          <p>
            {register
              ? 'Pick a username and password to claim your place.'
              : 'Log in with your username and password to manage your squad.'}
          </p>
          {register ? (
            <>
              <label>
                Manager name
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Arjun Mehta"
                  maxLength={60}
                />
              </label>
              <label>
                Username
                <input
                  required
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(normalizeUsernameInput(e.target.value))}
                  placeholder="e.g. arjun_fc"
                  minLength={3}
                  maxLength={20}
                />
                <small>3–20 characters · lowercase letters, numbers and underscores</small>
              </label>
            </>
          ) : (
            <label>
              Username
              <input
                type="text"
                required
                autoComplete="username"
                value={loginId}
                onChange={(e) => setLoginId(e.target.value)}
                placeholder="e.g. arjun_fc"
              />
              <small>Existing accounts signed up earlier with email can also enter their email here.</small>
            </label>
          )}
          <label>
            Password
            <input
              type="password"
              required={!completingSignedInSetup}
              minLength={6}
              autoComplete={register ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 6 characters"
            />
          </label>
          {error && <div className="form-message">{error}</div>}
          <button disabled={busy} className="button full">
            {busy
              ? 'Connecting to Firebase…'
              : register
                ? completingSignedInSetup
                  ? 'Finish account setup'
                  : 'Create account'
                : 'Log in'}{' '}
            <ArrowRight size={16} />
          </button>
          <div className="auth-switch">
            {register ? 'Already have an account?' : 'New to Touchline?'}{' '}
            <Link to={register ? '/login' : '/register'}>
              {register ? 'Log in' : 'Create an account'}
            </Link>
          </div>
          {!firebaseConfigured && (
            <div className="config-note">
              Account access is unavailable until Firebase is configured.
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
