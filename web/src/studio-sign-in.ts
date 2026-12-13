import { api, HttpError } from './model';

export async function openStudioSession(idToken: string, offline: boolean, onStarting: () => void, problemId?: string) {
  const credentials = { idToken };
  const login = (signal?: AbortSignal) =>
    api<{ email?: string; wakeRequired?: boolean }>('session', 'POST', credentials, signal);
  if (!offline) {
    const session = await login();
    if (session.email) return false;
    if (!session.wakeRequired) throw new Error('Could not open your studio session.');
  }

  const signal = AbortSignal.timeout(180000);
  try {
    const wake = () => api('wake', 'POST', { ...credentials, problemId }, signal);
    await wake();
    onStarting();
    let recheckAt = Date.now() + 15000;
    while (!signal.aborted) {
      try {
        const health = await api<{ app?: string }>('health', 'GET', undefined, signal);
        if (health.app === 'acis') break;
      } catch (error) {
        if (error instanceof HttpError && error.status < 500) throw error;
      }
      if (Date.now() >= recheckAt) {
        await wake();
        recheckAt = Date.now() + 15000;
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    signal.throwIfAborted();
    if (!(await login(signal)).email) throw new Error('The studio is still starting. Sign in again.');
    return true;
  } catch (error) {
    if (signal.aborted) throw new Error('The studio took too long to start. Try signing in again.');
    throw error;
  }
}
