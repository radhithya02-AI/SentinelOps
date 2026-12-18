const KEY = "sentinelops.session.v1";

// Storage can be blocked (private mode): then the token lives in memory for this tab only.
let memory: string | null = null;

export function getToken(): string | null {
  try {
    return localStorage.getItem(KEY) ?? memory;
  } catch {
    return memory;
  }
}

export function saveToken(token: string) {
  memory = token;
  try {
    localStorage.setItem(KEY, token);
  } catch {
    /* kept in memory */
  }
}

export function clearToken() {
  memory = null;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing to do */
  }
}

const listeners = new Set<() => void>();

/** Called when the server refuses a token it was sent, so the app can go back to sign-in. */
export function onUnauthorized(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const unauthorized = () => listeners.forEach((listener) => listener());
