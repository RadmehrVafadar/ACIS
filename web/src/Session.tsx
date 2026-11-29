import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import App from './App';
import { api, errorMessage } from './model';
import { Mark, Spinner } from './ui';

type FirebaseConfig = { apiKey: string; authDomain: string; projectId: string };
type SessionInfo =
  | { hosted: false }
  | { hosted: true; firebase: FirebaseConfig; user: { email: string } | null };

async function prepareGoogleSignIn(config: FirebaseConfig) {
  const [{ initializeApp }, sdk] = await Promise.all([import('@firebase/app'), import('@firebase/auth')]);
  const auth = sdk.initializeAuth(initializeApp(config), {
    persistence: sdk.inMemoryPersistence,
    popupRedirectResolver: sdk.browserPopupRedirectResolver,
  });
  const provider = new sdk.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return async () => {
    try {
      const { user } = await sdk.signInWithPopup(auth, provider);
      await api('session', 'POST', { idToken: await user.getIdToken() });
    } finally {
      await sdk.signOut(auth);
    }
  };
}

function SignIn({ config, onComplete }: { config: FirebaseConfig; onComplete: () => void }) {
  const [login, setLogin] = useState<(() => Promise<void>) | null>(null);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    // Prepare the SDK before the click so the popup opens during the browser's user gesture.
    prepareGoogleSignIn(config)
      .then((start) => { if (current) setLogin(() => start); })
      .catch((reason) => { if (current) setError(errorMessage(reason)); });
    return () => { current = false; };
  }, [config, retry]);
  async function submit() {
    setError('');
    if (!login) {
      setRetry((n) => n + 1);
      return;
    }
    setBusy(true);
    try {
      await login();
      onComplete();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {error && <p className="coach-error" role="alert">{error}</p>}
      <Button className="primary" disabled={busy || (!login && !error)} onClick={() => void submit()}>
        {(busy || (!login && !error)) && <Spinner />}
        {busy ? 'Signing in…' : error && !login ? 'Retry Google sign-in' : 'Sign in with Google'}
      </Button>
    </>
  );
}

export default function Session() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [message, setMessage] = useState('');
  const [request, setRequest] = useState<{ method: 'GET' | 'DELETE' }>({ method: 'GET' });
  const accountChanges = useRef<BroadcastChannel | null>(null);
  function refresh(method: 'GET' | 'DELETE' = 'GET') {
    setMessage('');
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
  function signedIn() {
    accountChanges.current?.postMessage('changed');
    refresh();
  }

  if (session?.hosted === false) return <App />;
  if (session?.hosted && session.user)
    return <App account={{ email: session.user.email, onSignOut: () => refresh('DELETE') }} />;
  const signingOut = request.method === 'DELETE' && !session;
  return (
    <div className="app">
      <main className="gate">
        <Mark />
        <h1>AI Coding Interview Studio</h1>
        {session && <p>Sign in with your invited Google account to open the practice library.</p>}
        {message && <p role="alert" className="coach-error">{message}</p>}
        {session?.hosted ? (
          <SignIn config={session.firebase} onComplete={signedIn} />
        ) : message ? (
          <Button className="primary" onClick={() => refresh(request.method)}>
            {signingOut ? 'Retry sign-out' : 'Retry connection'}
          </Button>
        ) : (
          <p role="status"><Spinner /> {signingOut ? 'Signing out…' : 'Opening studio…'}</p>
        )}
      </main>
    </div>
  );
}
