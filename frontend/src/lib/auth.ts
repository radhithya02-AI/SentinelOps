import { useCallback, useEffect, useState } from "react";
import { api } from "./api.ts";
import { clearToken, getToken, onUnauthorized, saveToken } from "./session.ts";

export type Auth =
  | { status: "checking" }
  | { status: "open" } // this server asks for no sign-in
  | { status: "signed-out"; notice: string | null }
  | { status: "signed-in"; username: string };

export const ENDED =
  "Your session ended. If the demo server restarted, its accounts were reset, so create your account again.";

/** Asks the backend who this is, and keeps asking while it is still waking up. */
export function useAuth() {
  const [auth, setAuth] = useState<Auth>({ status: "checking" });

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      const had = getToken() !== null;
      try {
        const session = await api.session();
        if (!live) return;
        if (!session.required) setAuth({ status: "open" });
        else if (session.username) setAuth({ status: "signed-in", username: session.username });
        else {
          clearToken();
          setAuth({ status: "signed-out", notice: had ? ENDED : null });
        }
      } catch {
        if (live) timer = setTimeout(check, 2000);
      }
    };
    void check();
    const off = onUnauthorized(() => {
      clearToken();
      setAuth({ status: "signed-out", notice: ENDED });
    });
    return () => {
      live = false;
      clearTimeout(timer);
      off();
    };
  }, []);

  const enter = useCallback((token: string, username: string) => {
    saveToken(token);
    setAuth({ status: "signed-in", username });
  }, []);

  const leave = useCallback(async () => {
    await api.signOut().catch(() => undefined); // the token is dropped here even if the server cannot be told
    clearToken();
    setAuth({ status: "signed-out", notice: null });
  }, []);

  return { auth, enter, leave };
}
