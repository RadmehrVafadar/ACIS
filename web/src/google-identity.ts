import { initializeApp, type FirebaseOptions } from '@firebase/app';
import { browserPopupRedirectResolver, GoogleAuthProvider, inMemoryPersistence, initializeAuth, signInWithPopup, signOut } from '@firebase/auth';

export default function googleIdentity(config: FirebaseOptions) {
  const auth = initializeAuth(initializeApp(config), {
    persistence: inMemoryPersistence, popupRedirectResolver: browserPopupRedirectResolver,
  });
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return async () => {
    try {
      const { user } = await signInWithPopup(auth, provider);
      return await user.getIdToken();
    } finally {
      await signOut(auth);
    }
  };
}
