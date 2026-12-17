import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown, Cpu, PencilLine, ScrollText, Search, UserRound } from "lucide-react";
import { useState } from "react";
import { clock, words } from "../../lib/format.ts";
import type { AuditTrace, ToolCall, TriageRun } from "../../types/api.ts";
import { ICON, Segmented } from "../ui.tsx";

/** Tool calls and `tool:*` audit rows are in the same order. Never re-sort: the server's order is the record. */
function pair(audit: AuditTrace[], run: TriageRun | null): { entry: AuditTrace; call?: ToolCall }[] {
  const calls = [...(run?.tool_calls ?? [])];
  return audit.map((entry) =>
    run && entry.details.run_id === run.id && entry.action.startsWith("tool:") ? { entry, call: calls.shift() } : { entry },
  );
}

const details = (entry: AuditTrace) =>
  Object.entries(entry.details).filter(([k, v]) => k !== "run_id" && v !== "").map(([k, v]) => `${k}=${v}`).join("  ");

export function AuditTimeline({ run, audit }: { run: TriageRun | null; audit: AuditTrace[] }) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<"run" | "all">("run");
  const rows = pair(audit, run).filter((r) => scope === "all" || !run || r.entry.details.run_id === run.id);

  return (
    <div className="panel">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full cursor-pointer items-center gap-2 rounded-[20px] p-5 text-left">
        <ScrollText {...ICON} />
        <span className="flex-1 text-[15px] font-semibold">Audit trace</span>
        <span className="font-mono text-xs text-faint">{run ? `${run.steps_taken} steps, ${run.tool_calls.length} tools` : `${audit.length} ${audit.length === 1 ? "entry" : "entries"}`}</span>
        <motion.span animate={{ rotate: open ? 180 : 0 }}><ChevronDown {...ICON} /></motion.span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="space-y-3 px-5 pb-5">
              {run && (
                <Segmented legend="Show" value={scope} onChange={setScope}
                  options={[{ value: "run", label: "This run" }, { value: "all", label: "Whole incident" }]} />
              )}
              <ol className="max-h-[28rem] overflow-y-auto pl-3">
                {rows.map(({ entry, call }) => {
                  const person = entry.actor.startsWith("human:");
                  const tool = entry.action.startsWith("tool:");
                  const Icon = person ? UserRound : call?.permission === "write" ? PencilLine : tool ? Search : Cpu;
                  return (
                    <li key={entry.id} className={`relative border-l border-line py-1.5 pl-6 ${tool ? "ml-3" : ""}`}>
                      <span className={`absolute top-1.5 -left-[11px] grid size-[22px] place-items-center rounded-full border bg-panel ${person ? "border-hold text-hold" : call?.permission === "write" ? "border-hold/60 text-hold" : "border-line text-dim"}`}>
                        <Icon size={12} strokeWidth={1.75} aria-hidden="true" />
                      </span>
                      <p className="flex justify-between gap-2 text-xs">
                        <span className="min-w-0 font-semibold break-words">{person ? `${entry.actor.slice(6)}: ` : ""}{words(entry.action.replace(":", " "))}</span>
                        <span className="shrink-0 font-mono text-faint">{clock(entry.ts)}</span>
                      </p>
                      {call ? (
                        <p className="font-mono text-[11px] break-all text-dim">
                          <span className={call.permission === "write" ? "text-hold" : "text-live"}>{call.permission}</span>{" "}
                          <span className={call.outcome === "ok" ? "text-good" : "text-bad"}>{call.outcome}</span>{" "}
                          {Object.keys(call.arguments).length > 0 && JSON.stringify(call.arguments)} {call.detail}
                        </p>
                      ) : (
                        details(entry) && <p className="font-mono text-[11px] break-all text-faint">{details(entry)}</p>
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
