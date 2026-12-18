import { useId, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../lib/api.ts";
import { errorText } from "../lib/format.ts";
import { Button } from "./ui.tsx";

type Mode = "in" | "up";

// The server enforces the same rules; checking here only saves a round trip.
const NAME = /^[A-Za-z0-9_.-]{3,32}$/;
export const problem = (mode: Mode, username: string, password: string): string | null => {
  if (mode === "in") return username && password ? null : "Enter your username and password";
  if (!NAME.test(username)) return "Usernames are 3 to 32 letters, numbers, dots, dashes or underscores";
  if (password.length < 8) return "Passwords need at least 8 characters";
  if (password.length > 128) return "Passwords can be at most 128 characters";
  return null;
};

export function SignIn({ notice, status, onDone }: {
  notice: string | null;
  status: ReactNode;
  onDone: (token: string, username: string) => void;
}) {
  const id = useId();
  const [mode, setMode] = useState<Mode>("in");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const up = mode === "up";

  async function submit(event: FormEvent) {
    event.preventDefault();
    const bad = problem(mode, username, password);
    if (bad) return setError(bad);
    setError(null);
    setBusy(true);
    try {
      const { token, username: name } = await (up ? api.signUp : api.signIn)(username, password);
      onDone(token, name);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  function switchTo(next: Mode) {
    setMode(next);
    setPassword("");
    setError(null);
  }

  return (
    <main className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-md space-y-5">
        <p className="display px-1 text-lg">SentinelOps</p>
        <form onSubmit={submit} noValidate className="rise panel space-y-5 p-6 sm:p-8" aria-labelledby={`${id}-title`}>
          <header className="space-y-2">
            <h1 id={`${id}-title`} className="display text-3xl text-balance">{up ? "Create an account" : "Sign in"}</h1>
            <p className="text-sm text-dim">
              Every account has its own incidents, triage runs and audit trail. Other visitors cannot see yours.
            </p>
          </header>
          {notice && <p className="rounded-[12px] bg-raised p-3 text-sm">{notice}</p>}
          <div>
            <label htmlFor={`${id}-name`} className="mb-1.5 block text-xs font-medium text-dim">Username</label>
            <input id={`${id}-name`} className="field h-11" autoComplete="username" autoCapitalize="none" spellCheck={false}
              maxLength={32} value={username} onChange={(e) => setUsername(e.target.value.trim())} />
          </div>
          <div>
            <label htmlFor={`${id}-pass`} className="mb-1.5 block text-xs font-medium text-dim">Password</label>
            <input id={`${id}-pass`} type="password" className="field h-11" autoComplete={up ? "new-password" : "current-password"}
              maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} />
            {up && <p className="mt-1.5 text-xs text-faint">At least 8 characters</p>}
          </div>
          {error && <p role="alert" className="text-sm font-medium text-bad">{error}</p>}
          <Button submit tone="primary" className="w-full" busy={busy}>{up ? "Create account" : "Sign in"}</Button>
          <p className="text-center text-sm text-dim">
            {up ? "Already have an account? " : "New here? "}
            <button type="button" className="cursor-pointer font-semibold text-live underline underline-offset-2" onClick={() => switchTo(up ? "in" : "up")}>
              {up ? "Sign in" : "Create an account"}
            </button>
          </p>
        </form>
        <div className="px-1">{status}</div>
      </div>
    </main>
  );
}
