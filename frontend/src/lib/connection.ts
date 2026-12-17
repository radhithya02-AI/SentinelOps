import { useEffect, useState } from "react";
import { api } from "./api.ts";

export type Link = "connecting" | "online" | "offline";
export interface Connection {
  link: Link;
  failures: number;
}

/** One missed poll is not an outage: a backend still booting is "connecting", not "offline". */
export function nextConnection({ link, failures }: Connection, ok: boolean): Connection {
  if (ok) return { link: "online", failures: 0 };
  const missed = failures + 1;
  return { link: link === "offline" || missed >= 3 ? "offline" : link, failures: missed };
}

export function useConnection(ms = 2000): Link {
  const [state, setState] = useState<Connection>({ link: "connecting", failures: 0 });
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let round = 0;
    const poll = async () => {
      const mine = ++round; // only the newest chain carries on
      const ok = await api.health().then(() => true, () => false);
      if (!live || mine !== round) return;
      setState((s) => nextConnection(s, ok));
      timer = setTimeout(poll, ms);
    };
    // A tab that was in the background may hold old misses: forget them and ask again now.
    const wake = () => {
      if (document.visibilityState !== "visible") return;
      clearTimeout(timer);
      setState((s) => ({ ...s, failures: 0 }));
      void poll();
    };
    document.addEventListener("visibilitychange", wake);
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [ms]);
  return state.link;
}
