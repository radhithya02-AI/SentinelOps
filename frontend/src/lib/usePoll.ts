import { useCallback, useEffect, useRef, useState } from "react";

/** Load now and every `ms`. A late answer for an earlier `key` is dropped. */
export function usePoll<T>(key: string | null, load: () => Promise<T>, ms: number) {
  const [state, setState] = useState<{ key: string; data: T | null; error: boolean } | null>(null);
  const loader = useRef(load);
  loader.current = load;
  const current = useRef(key);
  current.current = key;

  const refresh = useCallback(async () => {
    if (key === null) return;
    try {
      const data = await loader.current();
      if (current.current === key) setState({ key, data, error: false });
    } catch {
      if (current.current === key) {
        setState((s) => ({ key, data: s?.key === key ? s.data : null, error: true }));
      }
    }
  }, [key]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), ms);
    return () => clearInterval(timer);
  }, [refresh, ms]);

  const mine = state !== null && state.key === key;
  return { data: mine ? state.data : null, error: mine && state.error, refresh };
}
