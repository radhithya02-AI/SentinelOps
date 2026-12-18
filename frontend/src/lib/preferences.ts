import { useCallback, useState } from "react";

export const SIDEBAR_COLLAPSED = "sentinelops.sidebar-collapsed.v1";

function read(key: string) {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

/** A yes/no choice that survives a refresh. Blocked storage only means it is forgotten. */
export function useStoredFlag(key: string): [boolean, (next: boolean) => void] {
  const [value, setValue] = useState(() => read(key));
  const set = useCallback(
    (next: boolean) => {
      setValue(next);
      try {
        if (next) localStorage.setItem(key, "1");
        else localStorage.removeItem(key);
      } catch {
        /* nothing to do */
      }
    },
    [key],
  );
  return [value, set];
}
