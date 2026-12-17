import { motion } from "framer-motion";
import { CircleHelp, Gauge, ListChecks, ListTree, Plus, ShieldAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Console } from "./components/console/Console.tsx";
import { Launcher, Queue } from "./components/console/Rail.tsx";
import { Modal } from "./components/Modal.tsx";
import { Scorecard } from "./components/Scorecard.tsx";
import { Tour } from "./components/Tour.tsx";
import { Transition } from "./components/Transition.tsx";
import { Button, ErrorBoundary, ICON } from "./components/ui.tsx";
import { Welcome } from "./components/Welcome.tsx";
import { api } from "./lib/api.ts";
import { useConnection, type Link } from "./lib/connection.ts";
import { OPEN_RUNS } from "./lib/format.ts";
import { ACCEPTED, firstStep, hasAccepted, remember, TOURED, type Onboarding } from "./lib/onboarding.ts";
import { usePoll } from "./lib/usePoll.ts";
import type { Evaluation } from "./types/api.ts";

const TABS = [["Console", Gauge], ["Scorecard", ListChecks]] as const;
type Tab = (typeof TABS)[number][0];

export default function App() {
  const [tab, setTab] = useState<Tab>("Console");
  // Held here so that switching tabs keeps the selection and the last evaluation.
  const [selected, setSelected] = useState<string | null>(null);
  const [evaluation, setEvaluation] = useState<Evaluation | null>(null);
  const [panel, setPanel] = useState<"new" | "queue" | null>(null);
  const [onboarding, setOnboarding] = useState<Onboarding>(() => firstStep(window.location.search));
  const autoSelected = useRef(false);
  const main = useRef<HTMLElement>(null);

  const link = useConnection();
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

  const open = async (id: string) => {
    await queue.refresh();
    setSelected(id);
    setTab("Console");
    setPanel(null);
  };
  const pick = (id: string) => {
    setSelected(id);
    setTab("Console");
    setPanel(null);
  };

  const list = (
    <>
      <p className="flex justify-between gap-2 px-2 pb-2 text-xs text-faint">
        <span>{queue.data ? `${active} open` : "Incidents"}</span>
        {pending > 0 && <span className="font-medium text-hold">{pending} awaiting you</span>}
      </p>
      <Queue incidents={incidents} runs={runs} selected={tab === "Console" ? selected : null} loaded={queue.data !== null} onSelect={pick} />
    </>
  );
  const help = (
    <Button label="Overview and tour" className="w-10 shrink-0 !px-0" onClick={() => setOnboarding("welcome")}>
      <CircleHelp {...ICON} />
    </Button>
  );
  const brand = <span className="display text-lg">SentinelOps</span>;
  const status = <Status link={link} failing={failing} onFailing={() => setTab("Scorecard")} />;

  return (
    <div className="flex h-dvh flex-col lg:grid lg:h-auto lg:grid-cols-[256px_minmax(0,1fr)]">
      <aside className="hidden min-w-0 flex-col gap-4 border-r border-line bg-side p-4 lg:sticky lg:top-0 lg:flex lg:h-screen">
        <div className="flex items-center justify-between gap-2 px-2">
          {brand}
          {help}
        </div>
        <nav className="flex flex-col gap-1" aria-label="Views">
          {TABS.map(([name, Icon]) => (
            <button key={name} type="button" aria-current={tab === name ? "page" : undefined} onClick={() => setTab(name)}
              className={`relative flex h-10 cursor-pointer items-center gap-2 rounded-[10px] px-3 text-sm font-semibold transition-colors ${tab === name ? "text-panel" : "text-dim hover:bg-raised hover:text-ink"}`}>
              {tab === name && <motion.span layoutId="tab" className="absolute inset-0 rounded-[10px] bg-live" />}
              <Icon {...ICON} className="relative" />
              <span className="relative">{name}</span>
            </button>
          ))}
        </nav>
        {incidents.length > 0 && (
          <Button onClick={() => setPanel("new")}>
            <Plus {...ICON} />New incident
          </Button>
        )}
        <div className="flex min-h-0 flex-1 flex-col">{list}</div>
        <div className="border-t border-line px-2 pt-4">{status}</div>
      </aside>

      <header className="relative z-20 flex shrink-0 items-center justify-between gap-3 border-b border-line bg-side px-4 py-2 lg:hidden">
        {brand}
        <div className="flex min-w-0 items-center gap-3">
          {status}
          {help}
        </div>
      </header>

      <main ref={main} className="mx-auto min-h-0 w-full max-w-[1520px] min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-4 pt-4 sm:px-6 sm:pt-6 lg:overflow-visible lg:p-8">
        {/* Padding sits inside the scroller so the sticky approval form can reach its bottom edge. */}
        <div className="pb-6 lg:pb-0">
        <Transition view={tab}>
          <ErrorBoundary key={tab}>
            {tab === "Console" ? (
              <Console incidents={incidents} loaded={queue.data !== null} link={link} selected={selected}
                onClose={() => setSelected(null)} onCreated={open} refreshQueue={queue.refresh} />
            ) : (
              <Scorecard guards={guards.data} evaluation={evaluation} onEvaluation={setEvaluation} />
            )}
          </ErrorBoundary>
        </Transition>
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
    </div>
  );
}

const LINK: Record<Link, { text: string; dot: string }> = {
  online: { text: "Connected", dot: "bg-good" },
  connecting: { text: "Connecting", dot: "bg-faint" },
  offline: { text: "Offline", dot: "bg-bad" },
};

/** One thing: can the app reach its backend. A guardrail is mentioned only when it is failing. */
function Status({ link, failing, onFailing }: { link: Link; failing: number; onFailing: () => void }) {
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

function Task({ label, current = false, badge = 0, onClick, children }: {
  label: string;
  current?: boolean;
  badge?: number;
  onClick: () => void;
  children: React.ReactNode;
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
