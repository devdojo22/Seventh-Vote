import { useState } from 'react';
import { useNavigate } from 'react-router';
import { signOut } from './auth-session';

export function useSignOut() {
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOut();
    } catch {
      // This device is signed out either way. If the server wasn't reached, the sign-out stays marked as pending
      // and is finished before any tab or later visit could sign back in with the cookie.
    }
    void navigate('/login', { replace: true });
  };

  return { signingOut, handleSignOut };
}
