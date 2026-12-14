import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { SessionInfo } from "../../shared/types";
import { api, setCsrfToken } from "./api";

type SessionStatus = "loading" | "ready" | "error";

interface SessionContextValue {
  session: SessionInfo | null;
  status: SessionStatus;
  isSignedIn: boolean;
  isAdmin: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function loginHref(next: string): string {
  return `/auth/login?next=${encodeURIComponent(next)}`;
}

export function currentPath(): string {
  return `${window.location.pathname}${window.location.search}`;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [status, setStatus] = useState<SessionStatus>("loading");

  const refresh = useCallback(async () => {
    try {
      const next = await api.session();
      setCsrfToken(next.csrfToken);
      setSession(next);
      setStatus("ready");
    } catch {
      setCsrfToken(null);
      setSession(null);
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // The session is cleared locally even if the request failed.
    } finally {
      setCsrfToken(null);
      setSession(null);
      await refresh();
    }
  }, [refresh]);

  const value = useMemo<SessionContextValue>(
    () => ({
      session,
      status,
      isSignedIn: Boolean(session?.authenticated),
      isAdmin: Boolean(session?.isAdmin),
      refresh,
      logout,
    }),
    [session, status, refresh, logout],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside SessionProvider.");
  return value;
}
