import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import App from './App';
import { api, errorMessage, HttpError, readRoute, type Problem } from './model';
import { Mark, Spinner } from './ui';
import { openStudioSession } from './studio-sign-in';

type FirebaseConfig = { apiKey: string; authDomain: string; projectId: string };
type BrowseSession = {
  email: string;
  problems: Problem[];
  freshToken: () => string | null;
  signIn: () => Promise<string>;
};
type SessionInfo =
  | { hosted: false }
  | { hosted: true; firebase: FirebaseConfig; user: { email: string } | null; offline?: boolean; coldLibrary?: boolean };

const startupHash = '#starting-studio';

function openStudioWindow(url: string) {
  const studio = window.open(url, '_blank', 'popup,width=1280,height=900');
  if (studio) studio.opener = null;
  return studio;
}

function StudioStartup({ href, inOtherWindow }: { href?: string; inOtherWindow?: boolean }) {
  const heading = href ? 'Studio is ready' : 'Preparing your workspace';
  useEffect(() => {
    const previous = document.title;
    document.title = heading + ' - ACIS';
    return () => { document.title = previous; };
  }, [heading]);
  return (
    <main className="gate studio-startup">
      <div className="entrance-brand"><Mark /> ACIS</div>
      <h1>{heading}</h1>
      {href ? (
        <Button asChild className="primary">
          <a href={href} target="_blank" rel="noopener" onClick={event => {
            if (openStudioWindow(href)) event.preventDefault();
          }}>Open Studio</a>
        </Button>
      ) : (
        <p role="status"><Spinner /> {inOtherWindow ? 'Your workspace is opening in a new window.' : 'Starting the studio…'}</p>
      )}
    </main>
  );
}

function Entrance({ message, children }: { message: string; children: ReactNode }) {
  return (
    <main className="skyline entrance">
      <div className="entrance-copy">
        <div className="entrance-brand"><Mark /> ACIS</div>
        <h1>AI Coding<br /><span>Interview Studio</span></h1>
        <p>Debug a real codebase in your browser. Run tests, ask your AI coach for a hint, and review your fix.</p>
        {message && <p role="alert" className="coach-error">{message}</p>}
        {children}
      </div>
    </main>
  );
}

function SignIn({ config, offline, message, onBrowse, onComplete }: {
  config: FirebaseConfig;
  offline: boolean;
  message: string;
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
        onBrowse({ ...library, freshToken: () => Date.now() < until ? idToken : null, signIn: getToken });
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
  if (starting) return <StudioStartup />;
  return (
    <Entrance message={message}>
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
    </Entrance>
  );
}

export default function Session() {
  return location.hash === startupHash ? <StudioStartup /> : <StudioSession />;
}

function StudioSession() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [browsing, setBrowsing] = useState<BrowseSession | null>(null);
  const [starting, setStarting] = useState<'window' | 'page' | null>(null);
  const [readyUrl, setReadyUrl] = useState('');
  const [message, setMessage] = useState('');
  const [request, setRequest] = useState<{ method: 'GET' | 'DELETE' }>({ method: 'GET' });
  const accountChanges = useRef<BroadcastChannel | null>(null);
  function refresh(method: 'GET' | 'DELETE' = 'GET') {
    setMessage('');
    setBrowsing(null);
    setSession(null);
    setReadyUrl('');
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
    if (woke) setReadyUrl(location.href);
    else refresh();
  }

  async function startStudio(problemId?: string, seed?: string) {
    if (!browsing || starting) return;
    const token = browsing.freshToken();
    // Keep the click available to Google if the learner needs to sign in again.
    const studio = token ? openStudioWindow(new URL(startupHash, location.href).href) : null;
    setStarting(studio ? 'window' : 'page');
    setMessage('');
    try {
      const idToken = token ?? await browsing.signIn();
      await openStudioSession(idToken, true, () => {}, problemId);
      let destination = location.href;
      if (problemId) {
        try {
          const { id } = await api<{ id: string }>('attempts', 'POST', { problemId, seed });
          destination = new URL('?attempt=' + encodeURIComponent(id), destination).href;
        } catch (error) {
          // A returning learner or a full studio should see current attempts and availability.
          if (!(error instanceof HttpError && [409, 503].includes(error.status))) throw error;
        }
      }
      accountChanges.current?.postMessage('changed');
      if (studio && !studio.closed) {
        studio.location.replace(destination);
        refresh();
      } else {
        setReadyUrl(destination);
      }
    } catch (error) {
      studio?.close();
      setBrowsing(null);
      setMessage(errorMessage(error));
    } finally {
      setStarting(null);
    }
  }

  if (readyUrl) return <StudioStartup href={readyUrl} />;
  if (starting) return <StudioStartup inOtherWindow={starting === 'window'} />;
  if (session?.hosted === false) return <App />;
  if (session?.hosted && session.user)
    return <App account={{ email: session.user.email, onSignOut: () => refresh('DELETE') }} />;
  if (browsing)
    return <App account={{ email: browsing.email, onSignOut: () => refresh() }}
      sleeping={{ problems: browsing.problems, start: startStudio }} />;
  if (session?.hosted)
    return <SignIn config={session.firebase} offline={session.offline === true} message={message} onComplete={signedIn}
      onBrowse={session.offline && session.coldLibrary && !readRoute().id ? setBrowsing : undefined} />;
  const signingOut = request.method === 'DELETE' && !session;
  return (
    <Entrance message={message}>
      {message ? (
        <Button className="primary" onClick={() => refresh(request.method)}>
          {signingOut ? 'Retry sign-out' : 'Retry connection'}
        </Button>
      ) : (
        <p role="status"><Spinner /> {signingOut ? 'Signing out…' : 'Opening studio…'}</p>
      )}
    </Entrance>
  );
}
