import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import App from './App';
import { api, errorMessage, HttpError, readRoute, type Problem } from './model';
import { Mark, Spinner } from './ui';
import { openStudioSession } from './studio-sign-in';

type FirebaseConfig = { apiKey: string; authDomain: string; projectId: string };
type BrowseSession = { email: string; problems: Problem[]; credentials: () => Promise<string> };
type SessionInfo =
  | { hosted: false }
  | { hosted: true; firebase: FirebaseConfig; user: { email: string } | null; offline?: boolean; coldLibrary?: boolean };

function SignIn({ config, offline, onBrowse, onComplete }: {
  config: FirebaseConfig;
  offline: boolean;
  onBrowse?: (session: BrowseSession) => void;
  onComplete: (woke: boolean) => void;
}) {
  const [getToken, setGetToken] = useState<(() => Promise<string>) | null>(null);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    // Prepare the SDK before the click so the popup opens during the browser's user gesture.
    import('./google-identity').then(module => module.default(config))
      .then((login) => { if (current) setGetToken(() => login); })
      .catch((reason) => { if (current) setError(errorMessage(reason)); });
    return () => { current = false; };
  }, [config, retry]);
  async function submit() {
    setError('');
    if (!getToken) {
      setRetry((n) => n + 1);
      return;
    }
    setBusy(true);
    try {
      const idToken = await getToken();
      if (onBrowse) {
        // Keep credentials in this tab only. Allow three minutes for a cold boot within the five-minute login window.
        const until = Date.now() + 110000;
        const library = await api<Pick<BrowseSession, 'problems' | 'email'>>('wake', 'POST', { browse: true, idToken });
        onBrowse({ ...library, credentials: () => Date.now() < until ? Promise.resolve(idToken) : getToken() });
      } else {
        onComplete(await openStudioSession(idToken, offline, () => setStarting(true)));
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
      setStarting(false);
    }
  }
  if (starting) return <p role="status"><Spinner /> Starting the studio…</p>;
  return (
    <>
      {error && <p className="coach-error" role="alert">{error}</p>}
      <Button className="login-button" disabled={busy || (!getToken && !error)} onClick={() => void submit()}>
        {(busy || (!getToken && !error)) && <Spinner />}
        {!busy && getToken && (
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path fill="#4285f4" d="M22.6 12.3q0-1.1-.2-2.1H12v4.1h6a5.1 5.1 0 0 1-2.2 3.4l3.5 2.7q3.3-3 3.3-8.1" />
            <path fill="#34a853" d="M12 23q4.5 0 7.3-2.6l-3.5-2.7a6.6 6.6 0 0 1-10-3.6l-3.7 2.8A11 11 0 0 0 12 23" />
            <path fill="#fbbc05" d="M5.8 14.1a6.7 6.7 0 0 1 0-4.2L2.1 7.1a11 11 0 0 0 0 9.8z" />
            <path fill="#ea4335" d="M5.8 9.9A6.6 6.6 0 0 1 12 5.4a6 6 0 0 1 4.2 1.7l3.2-3.2A10.6 10.6 0 0 0 12 1a11 11 0 0 0-9.9 6.1z" />
          </svg>
        )}
        {busy ? 'Signing in…' : error && !getToken ? 'Retry Google sign-in' : 'Sign in with Google'}
      </Button>
    </>
  );
}

export default function Session() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [browsing, setBrowsing] = useState<BrowseSession | null>(null);
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState('');
  const [request, setRequest] = useState<{ method: 'GET' | 'DELETE' }>({ method: 'GET' });
  const accountChanges = useRef<BroadcastChannel | null>(null);
  function refresh(method: 'GET' | 'DELETE' = 'GET') {
    setMessage('');
    setBrowsing(null);
    setSession(null);
    setRequest({ method });
  }
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      if (request.method === 'DELETE') {
        await api('session', 'DELETE', {}, controller.signal);
        accountChanges.current?.postMessage('changed');
        history.replaceState(null, '', location.pathname);
      }
      const info = await api<SessionInfo>('session', 'GET', undefined, controller.signal);
      if (!controller.signal.aborted) setSession(info);
    }
    load().catch((reason) => {
      if (!controller.signal.aborted) setMessage(errorMessage(reason));
    });
    return () => controller.abort();
  }, [request]);
  useEffect(() => {
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('acis-session') : null;
    accountChanges.current = channel;
    if (channel) channel.onmessage = () => refresh();
    function ended(event: Event) {
      setBrowsing(null);
      setSession((previous) => previous?.hosted ? { ...previous, user: null } : previous);
      const detail = (event as CustomEvent).detail;
      setMessage(typeof detail === 'string' && detail ? detail : 'Your session ended. Sign in again.');
    }
    window.addEventListener('acis-session-ended', ended);
    return () => {
      window.removeEventListener('acis-session-ended', ended);
      channel?.close();
      accountChanges.current = null;
    };
  }, []);
  function signedIn(woke: boolean) {
    accountChanges.current?.postMessage('changed');
    if (woke) window.location.reload();
    else refresh();
  }

  async function startStudio(problemId?: string, seed?: string) {
    if (!browsing || starting) return;
    setStarting(true);
    setMessage('');
    try {
      const idToken = await browsing.credentials();
      await openStudioSession(idToken, true, () => {}, problemId);
      if (problemId) {
        try {
          const { id } = await api<{ id: string }>('attempts', 'POST', { problemId, seed });
          accountChanges.current?.postMessage('changed');
          window.location.replace('?attempt=' + encodeURIComponent(id));
          return;
        } catch (error) {
          // A returning learner or a full studio should see current attempts and availability.
          if (!(error instanceof HttpError && [409, 503].includes(error.status))) throw error;
        }
      }
      signedIn(true);
    } catch (error) {
      setBrowsing(null);
      setStarting(false);
      setMessage(errorMessage(error));
    }
  }

  if (session?.hosted === false) return <App />;
  if (session?.hosted && session.user)
    return <App account={{ email: session.user.email, onSignOut: () => refresh('DELETE') }} />;
  if (browsing && !starting)
    return <App account={{ email: browsing.email, onSignOut: () => refresh() }}
      sleeping={{ problems: browsing.problems, start: startStudio }} />;
  const signingOut = request.method === 'DELETE' && !session;
  return (
    <main className="skyline entrance">
      <div className="entrance-copy">
        <div className="entrance-brand"><Mark /> ACIS</div>
        <h1>AI Coding<br /><span>Interview Studio</span></h1>
        <p>Debug a real codebase in your browser. Run tests, ask your AI coach for a hint, and review your fix.</p>
        {message && <p role="alert" className="coach-error">{message}</p>}
        {starting ? (
          <p role="status"><Spinner /> Starting the studio…</p>
        ) : session?.hosted ? (
          <SignIn config={session.firebase} offline={session.offline === true} onComplete={signedIn}
            onBrowse={session.offline && session.coldLibrary && !readRoute().id ? setBrowsing : undefined} />
        ) : message ? (
          <Button className="primary" onClick={() => refresh(request.method)}>
            {signingOut ? 'Retry sign-out' : 'Retry connection'}
          </Button>
        ) : (
          <p role="status"><Spinner /> {signingOut ? 'Signing out…' : 'Opening studio…'}</p>
        )}
      </div>
    </main>
  );
}
