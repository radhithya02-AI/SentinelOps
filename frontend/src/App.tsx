import { useReducedMotion } from "framer-motion";
import {
  CircleHelp, Gauge, ListChecks, ListTree, LogOut, PanelLeftClose, PanelLeftOpen, Plus, ShieldAlert, X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Blast } from "./components/Blast.tsx";
import { Console, Offline } from "./components/console/Console.tsx";
import { Launcher, Queue } from "./components/console/Rail.tsx";
import { Modal } from "./components/Modal.tsx";
import { Scorecard } from "./components/Scorecard.tsx";
import { SignIn } from "./components/SignIn.tsx";
import { Tour } from "./components/Tour.tsx";
import { Button, ErrorBoundary, ICON, useToast } from "./components/ui.tsx";
import { Welcome } from "./components/Welcome.tsx";
import { api } from "./lib/api.ts";
import { useAuth } from "./lib/auth.ts";
import { useConnection, type Link } from "./lib/connection.ts";
import { errorText, OPEN_RUNS } from "./lib/format.ts";
import { ACCEPTED, firstStep, hasAccepted, remember, TOURED, type Onboarding } from "./lib/onboarding.ts";
import { SIDEBAR_COLLAPSED, useStoredFlag } from "./lib/preferences.ts";
import { usePoll } from "./lib/usePoll.ts";
import type { Evaluation } from "./types/api.ts";

const TABS = [["Console", Gauge], ["Scorecard", ListChecks]] as const;
type Tab = (typeof TABS)[number][0];

/** How long the burst plays before the new incident is shown. */
const REVEAL_MS = 380;

export default function App() {
  const link = useConnection();
  const { auth, enter, leave } = useAuth();

  if (auth.status === "checking") {
    return link === "offline" ? (
      <main className="mx-auto max-w-2xl px-4 py-10"><Offline /></main>
    ) : (
      <p className="p-8 text-sm text-faint">Connecting to the backend</p>
    );
  }
  if (auth.status === "signed-out") return <SignIn notice={auth.notice} status={<Status link={link} />} onDone={enter} />;
  const username = auth.status === "signed-in" ? auth.username : null;
  // Keyed by who is signed in, so nothing one person opened is still on screen for the next.
  return <Shell key={username ?? "local"} link={link} username={username} onSignOut={() => void leave()} />;
}

function Shell({ link, username, onSignOut }: { link: Link; username: string | null; onSignOut: () => void }) {
  const toast = useToast();
  const still = useReducedMotion();
  const [tab, setTab] = useState<Tab>("Console");
  // Held here so that switching tabs keeps the selection and the last evaluation.
  const [selected, setSelected] = useState<string | null>(null);
  const [evaluation, setEvaluation] = useState<Evaluation | null>(null);
  const [panel, setPanel] = useState<"new" | "queue" | null>(null);
  const [onboarding, setOnboarding] = useState<Onboarding>(() => firstStep(window.location.search));
  const [collapsed, setCollapsed] = useStoredFlag(SIDEBAR_COLLAPSED);
  const [burst, setBurst] = useState(0);
  const autoSelected = useRef(false);
  const main = useRef<HTMLElement>(null);

  const queue = usePoll("queue", () => Promise.all([api.incidents(), api.runs()]), 3000);
  const guards = usePoll("guards", api.guardrails, 5000);

  const [incidents = [], runs = []] = queue.data ?? [];
  const active = incidents.filter((i) => i.status === "open").length;
  const pending = runs.filter((r) => OPEN_RUNS.includes(r.status)).length;
  const failing = link === "online" ? (guards.data ?? []).filter((g) => g.status === "fail").length : 0;

  // Open the first incident once. After that, closing one leaves the start view up.
  const first = incidents[0]?.id;
  useEffect(() => {
    if (autoSelected.current || !first) return;
    autoSelected.current = true;
    setSelected((s) => s ?? first);
  }, [first]);

  // A new view or incident starts at its top, not at the last one's scroll position.
  useEffect(() => {
    main.current?.scrollTo?.(0, 0);
    window.scrollTo(0, 0);
  }, [tab, selected]);

  /** Show an incident just made. A new one is announced with a burst, unless motion is reduced. */
  const open = async (id: string, fresh = false) => {
    await queue.refresh();
    setPanel(null); // before the burst: an open dialog would sit over it
    if (fresh && !still) {
      setBurst((n) => n + 1);
      await new Promise((done) => setTimeout(done, REVEAL_MS));
    }
    setSelected(id);
    setTab("Console");
  };
  const pick = (id: string) => {
    setSelected(id);
    setTab("Console");
    setPanel(null);
  };
  const remove = async (id: string) => {
    try {
      await api.deleteIncident(id);
      setSelected((s) => (s === id ? null : s));
      await queue.refresh();
      toast("Incident deleted");
    } catch (e) {
      toast(errorText(e), "bad");
    }
  };

  const list = (
    <>
      <p className="flex justify-between gap-2 px-2 pb-2 text-xs text-faint">
        <span>{queue.data ? `${active} open` : "Incidents"}</span>
        {pending > 0 && <span className="font-medium text-hold">{pending} awaiting you</span>}
      </p>
      <Queue incidents={incidents} runs={runs} selected={tab === "Console" ? selected : null} loaded={queue.data !== null}
        onSelect={pick} onDelete={remove} />
    </>
  );
  const help = (
    <Button label="Overview and tour" className="w-10 shrink-0 !px-0" onClick={() => setOnboarding("welcome")}>
      <CircleHelp {...ICON} />
    </Button>
  );
  const signOutIcon = username && (
    <Button label="Sign out" className="w-10 shrink-0 !px-0" onClick={onSignOut}><LogOut {...ICON} /></Button>
  );
  const brand = <span className="display text-lg">SentinelOps</span>;
  const status = <Status link={link} failing={failing} onFailing={() => setTab("Scorecard")} />;

  return (
    <div className={`flex h-dvh flex-col lg:grid lg:h-auto ${collapsed ? "lg:grid-cols-[64px_minmax(0,1fr)]" : "lg:grid-cols-[256px_minmax(0,1fr)]"}`}>
      <aside className={`hidden min-w-0 flex-col border-r border-line bg-side lg:sticky lg:top-0 lg:flex lg:h-screen ${collapsed ? "items-center gap-2 p-3" : "gap-4 p-4"}`}>
        {collapsed ? (
          <>
            <Button label="Expand sidebar" className="w-10 shrink-0 !px-0" onClick={() => setCollapsed(false)}>
              <PanelLeftOpen {...ICON} />
            </Button>
            <nav className="flex flex-col gap-1" aria-label="Views">
              {TABS.map(([name, Icon]) => (
                <RailButton key={name} label={name} current={tab === name} onClick={() => setTab(name)}><Icon {...ICON} /></RailButton>
              ))}
            </nav>
            {incidents.length > 0 && (
              <>
                <RailButton label="Incidents" dot={pending > 0} onClick={() => setPanel("queue")}><ListTree {...ICON} /></RailButton>
                <RailButton label="New incident" onClick={() => setPanel("new")}><Plus {...ICON} /></RailButton>
              </>
            )}
            <div className="mt-auto flex flex-col items-center gap-3">
              {signOutIcon}
              {help}
              <Status link={link} failing={failing} compact />
            </div>
          </>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2 px-2">
              {brand}
              <Button label="Collapse sidebar" className="w-10 shrink-0 !px-0" onClick={() => setCollapsed(true)}>
                <PanelLeftClose {...ICON} />
              </Button>
            </div>
            <nav className="flex flex-col gap-1" aria-label="Views">
              {TABS.map(([name, Icon]) => (
                // No transition: switching views is instant.
                <button key={name} type="button" aria-current={tab === name ? "page" : undefined} onClick={() => setTab(name)}
                  className={`flex h-10 cursor-pointer items-center gap-2 rounded-[10px] px-3 text-sm font-semibold ${tab === name ? "bg-live text-panel" : "text-dim hover:bg-raised hover:text-ink"}`}>
                  <Icon {...ICON} />
                  {name}
                </button>
              ))}
            </nav>
            {incidents.length > 0 && (
              <Button onClick={() => setPanel("new")}>
                <Plus {...ICON} />New incident
              </Button>
            )}
            <div className="flex min-h-0 flex-1 flex-col">{list}</div>
            <div className="space-y-3 border-t border-line px-2 pt-4">
              {username && (
                <div className="flex items-center justify-between gap-2">
                  <p className="min-w-0 truncate text-sm font-medium" title={username}>
                    <span className="sr-only">Signed in as </span>{username}
                  </p>
                  <Button className="min-h-9 shrink-0 px-3" onClick={onSignOut}><LogOut {...ICON} />Sign out</Button>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                {status}
                {help}
              </div>
            </div>
          </>
        )}
      </aside>

      <header className="relative z-20 flex shrink-0 items-center justify-between gap-3 border-b border-line bg-side px-4 py-2 lg:hidden">
        {brand}
        <div className="flex min-w-0 items-center gap-3">
          {status}
          {help}
          {signOutIcon}
        </div>
      </header>

      <main ref={main} className="mx-auto min-h-0 w-full max-w-[1520px] min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-4 pt-4 sm:px-6 sm:pt-6 lg:overflow-visible lg:p-8">
        {/* Padding sits inside the scroller so the sticky approval form can reach its bottom edge. */}
        <div className="pb-6 lg:pb-0">
          <ErrorBoundary key={tab}>
            {tab === "Console" ? (
              <Console incidents={incidents} loaded={queue.data !== null} link={link} selected={selected}
                onClose={() => setSelected(null)} onCreated={open} onDelete={remove} refreshQueue={queue.refresh} />
            ) : (
              <Scorecard guards={guards.data} evaluation={evaluation} onEvaluation={setEvaluation} />
            )}
          </ErrorBoundary>
        </div>
      </main>

      <nav className="relative z-20 grid shrink-0 grid-cols-4 gap-1 border-t border-line bg-side p-2 pb-[calc(8px+env(safe-area-inset-bottom))] lg:hidden" aria-label="Taskbar">
        {TABS.map(([name, Icon]) => (
          <Task key={name} label={name} current={tab === name} onClick={() => setTab(name)}><Icon {...ICON} /></Task>
        ))}
        <Task label="Incidents" badge={pending} onClick={() => setPanel("queue")}><ListTree {...ICON} /></Task>
        <Task label="New" onClick={() => setPanel("new")}><Plus {...ICON} /></Task>
      </nav>

      {panel && (
        <Modal label={panel === "new" ? "New incident" : "Incidents"} onClose={() => setPanel(null)}>
          <div className="space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h2 className="display text-xl">{panel === "new" ? "New incident" : "Incidents"}</h2>
              <Button label="Close" className="w-10 !px-0" onClick={() => setPanel(null)}><X {...ICON} /></Button>
            </div>
            {panel === "new" ? <Launcher incidents={incidents} onReady={open} /> : <div>{list}</div>}
          </div>
        </Modal>
      )}

      {onboarding === "welcome" && (
        <Welcome
          accounts={username !== null}
          onAccept={() => {
            remember(ACCEPTED);
            setOnboarding("tour");
          }}
          onClose={hasAccepted() ? () => setOnboarding(null) : undefined}
        />
      )}
      {onboarding === "tour" && (
        <Tour onDone={() => {
          remember(TOURED);
          setOnboarding(null);
        }} />
      )}
      {burst > 0 && <Blast key={burst} onDone={() => setBurst(0)} />}
    </div>
  );
}

const LINK: Record<Link, { text: string; dot: string }> = {
  online: { text: "Connected", dot: "bg-good" },
  connecting: { text: "Connecting", dot: "bg-faint" },
  offline: { text: "Offline", dot: "bg-bad" },
};

/** One thing: can the app reach its backend. A guardrail is mentioned only when it is failing. */
function Status({ link, failing = 0, onFailing, compact = false }: {
  link: Link;
  failing?: number;
  onFailing?: () => void;
  compact?: boolean;
}) {
  if (compact) {
    // A dot in the slim sidebar; the words stay for screen readers and the tooltip.
    return (
      <p className="flex items-center" role="status" aria-label="Backend" title={failing > 0 ? "A guardrail is failing" : LINK[link].text}>
        <span className={`size-2.5 rounded-full ${failing > 0 ? "bg-bad" : LINK[link].dot}`} />
        <span className="sr-only">{LINK[link].text}</span>
      </p>
    );
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      <p className="flex items-center gap-2 text-dim" role="status" aria-label="Backend">
        <span className={`size-2 rounded-full ${LINK[link].dot}`} />
        {LINK[link].text}
      </p>
      {failing > 0 && (
        <button type="button" onClick={onFailing} className="flex cursor-pointer items-center gap-1.5 font-semibold text-bad">
          <ShieldAlert {...ICON} />{failing === 1 ? "A guardrail is failing" : `${failing} guardrails are failing`}
        </button>
      )}
    </div>
  );
}

/** An icon-only control for the slim sidebar. */
function RailButton({ label, current = false, dot = false, onClick, children }: {
  label: string;
  current?: boolean;
  dot?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" aria-label={label} title={label} aria-current={current ? "page" : undefined} onClick={onClick}
      className={`relative grid size-10 shrink-0 cursor-pointer place-items-center rounded-[10px] ${current ? "bg-live text-panel" : "text-dim hover:bg-raised hover:text-ink"}`}>
      {children}
      {dot && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-hold" />}
    </button>
  );
}

function Task({ label, current = false, badge = 0, onClick, children }: {
  label: string;
  current?: boolean;
  badge?: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" aria-current={current ? "page" : undefined} onClick={onClick}
      className={`relative flex min-h-12 min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-[10px] text-[11px] font-semibold ${current ? "bg-live text-panel" : "text-dim"}`}>
      {children}
      {label}
      {badge > 0 && <span className="absolute top-1 right-[calc(50%-24px)] rounded-full bg-hold px-1.5 font-mono text-[10px] text-panel">{badge}</span>}
    </button>
  );
}
