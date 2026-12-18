import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, Info, Loader2, X } from "lucide-react";
import {
  Component, createContext, useCallback, useContext, useId, useRef, useState, type ReactNode,
} from "react";
import type { IncidentStatus, Severity } from "../types/api";

export const ICON = { size: 16, strokeWidth: 1.75, "aria-hidden": true } as const;

const TONES = {
  primary: "bg-ink text-panel hover:bg-live",
  hold: "bg-hold text-panel hover:bg-hold/85",
  bad: "border border-bad/50 text-bad hover:bg-bad/10",
  ghost: "border border-line bg-raised text-ink hover:border-ink/40",
};

/** `submit` is only for a form's own button. Everything else, the approval buttons included, stays type="button". */
export function Button({ tone = "ghost", busy = false, disabled, onClick, children, className = "", label, submit = false }: {
  tone?: keyof typeof TONES;
  busy?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
  className?: string;
  label?: string;
  submit?: boolean;
}) {
  return (
    <button
      type={submit ? "submit" : "button"}
      aria-label={label}
      aria-busy={busy}
      disabled={disabled || busy}
      onClick={onClick}
      className={`inline-flex min-h-10 cursor-pointer items-center justify-center gap-2 rounded-[10px] px-4 text-sm font-semibold transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100 ${TONES[tone]} ${className}`}
    >
      {busy && <Loader2 {...ICON} className="animate-spin" />}
      {children}
    </button>
  );
}

/** A pill picker built on native radios, so arrows and screen readers work as usual. */
export function Segmented<T extends string | number>({ legend, value, options, onChange }: {
  legend: string;
  value: T;
  options: { value: T; label: string; hint?: string }[];
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-xs font-medium text-dim">{legend}</legend>
      <div className="flex flex-wrap gap-1 rounded-[12px] border border-line bg-canvas p-1">
        {options.map((o) => (
          <label key={o.value} className="relative min-w-0 flex-1 cursor-pointer">
            <input type="radio" name={name} className="peer sr-only" checked={o.value === value} onChange={() => onChange(o.value)} />
            {o.value === value && (
              <motion.span layoutId={name} className="absolute inset-0 rounded-lg border border-ink/20 bg-raised" />
            )}
            <span className={`relative block rounded-lg px-3 py-1.5 text-center text-[13px] font-medium whitespace-nowrap peer-focus-visible:outline-2 peer-focus-visible:outline-live ${o.value === value ? "text-ink" : "text-dim hover:text-ink"}`}>
              {o.label}
              {o.hint && <span className="block font-mono text-[11px] font-normal text-faint">{o.hint}</span>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const SEVERITY: Record<Severity, string> = { sev1: "text-bad", sev2: "text-warn", sev3: "text-faint" };

export const SeverityBadge = ({ severity }: { severity: Severity }) => (
  <span className={`font-mono text-xs font-medium ${SEVERITY[severity]}`}>{severity.toUpperCase()}</span>
);

export const STATUS_DOT: Record<IncidentStatus | "waiting", string> = {
  open: "bg-live",
  waiting: "bg-hold",
  mitigated: "bg-good",
  resolved: "bg-faint",
};

export const Heading = ({ children, aside }: { children: ReactNode; aside?: ReactNode }) => (
  <div className="flex flex-wrap items-center justify-between gap-2">
    <h2 className="text-[15px] font-semibold">{children}</h2>
    {aside}
  </div>
);

type Tone = "info" | "good" | "bad";
interface Toast { id: number; tone: Tone; text: string }
const ToastContext = createContext<(text: string, tone?: Tone) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(0);
  const dismiss = (id: number) => setToasts((list) => list.filter((t) => t.id !== id));
  const push = useCallback((text: string, tone: Tone = "info") => {
    const id = next.current++;
    // The same message twice is noise: keep the newest only.
    setToasts((list) => [...list.filter((t) => t.text !== text).slice(-2), { id, tone, text }]);
    setTimeout(() => dismiss(id), tone === "bad" ? 8000 : 4500);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div role="status" aria-live="polite" className="pointer-events-none fixed top-20 right-4 left-4 z-50 flex flex-col items-end gap-2">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, y: 16, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, x: 24 }}
              className={`pointer-events-auto flex max-w-sm items-start gap-3 rounded-xl border bg-raised py-3 pr-2 pl-4 text-sm shadow-lg shadow-ink/20 ${t.tone === "bad" ? "border-bad/40" : t.tone === "good" ? "border-good/40" : "border-line"}`}
            >
              <span className={`mt-0.5 ${t.tone === "bad" ? "text-bad" : t.tone === "good" ? "text-good" : "text-live"}`}>
                {t.tone === "bad" ? <AlertTriangle {...ICON} /> : t.tone === "good" ? <CheckCircle2 {...ICON} /> : <Info {...ICON} />}
              </span>
              <span className="min-w-0 break-words">{t.text}</span>
              <button type="button" aria-label="Dismiss" onClick={() => dismiss(t.id)} className="cursor-pointer rounded p-1 text-faint hover:text-ink">
                <X {...ICON} />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="panel m-4 space-y-3 p-6">
        <p className="font-semibold">This view stopped working</p>
        <p className="font-mono text-sm text-bad">{this.state.error.message}</p>
        <Button onClick={() => this.setState({ error: null })}>Try again</Button>
      </div>
    );
  }
}
