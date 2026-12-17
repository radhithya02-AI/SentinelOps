export const ACCEPTED = "sentinelops.accepted.v1";
export const TOURED = "sentinelops.toured.v1";

export type Onboarding = "welcome" | "tour" | null;

/** Storage can be blocked (private mode): then the gate simply shows again next visit. */
export function remember(key: string) {
  try {
    localStorage.setItem(key, "1");
  } catch {
    /* nothing to do */
  }
}

const has = (key: string) => {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
};

/** Where a visitor starts. `?reset-onboarding` in the address forgets both answers. */
export function firstStep(search = ""): Onboarding {
  if (new URLSearchParams(search).has("reset-onboarding")) {
    try {
      localStorage.removeItem(ACCEPTED);
      localStorage.removeItem(TOURED);
    } catch {
      /* nothing to do */
    }
  }
  if (!has(ACCEPTED)) return "welcome";
  return has(TOURED) ? null : "tour";
}

export const hasAccepted = () => has(ACCEPTED);
