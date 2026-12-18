import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Queue } from "../../src/components/console/Rail.tsx";
import { STEPS, Tour } from "../../src/components/Tour.tsx";
import { Welcome } from "../../src/components/Welcome.tsx";
import type { Incident } from "../../src/types/api.ts";

afterEach(cleanup);

// jsdom has no modal dialogs; showing one only needs the open attribute here.
HTMLDialogElement.prototype.showModal = function () { this.open = true; };
HTMLDialogElement.prototype.close = function () { this.open = false; };

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });

describe("acceptance gate", () => {
  it("cannot be passed or closed before the box is ticked", () => {
    const accept = vi.fn();
    render(<Welcome onAccept={accept} />);
    expect(button(/accept and continue/i).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    const escape = new Event("cancel", { cancelable: true });
    screen.getByRole("dialog").dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(button(/accept and continue/i));
    expect(accept).toHaveBeenCalledOnce();
  });

  it("can be closed when reviewed again", () => {
    const close = vi.fn();
    render(<Welcome onAccept={vi.fn()} onClose={close} />);
    fireEvent.click(button("Close"));
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("tour", () => {
  it("covers every area in order, goes back and finishes", () => {
    const done = vi.fn();
    render(<Tour onDone={done} />);
    for (const [i, step] of STEPS.entries()) {
      expect(screen.getByRole("heading", { name: step.title })).toBeDefined();
      if (i < STEPS.length - 1) fireEvent.click(button("Next"));
    }
    fireEvent.click(button("Back"));
    fireEvent.click(button("Next"));
    fireEvent.click(button("Finish"));
    expect(done).toHaveBeenCalledOnce();
    expect(STEPS.map((s) => s.area)).toEqual(["queue", "telemetry", "decision", "audit", "scorecard"]);
  });

  it("can be skipped or closed", () => {
    const done = vi.fn();
    render(<Tour onDone={done} />);
    fireEvent.click(button("Skip"));
    fireEvent.click(button("Close tour"));
    expect(done).toHaveBeenCalledTimes(2);
  });
});

describe("incident queue", () => {
  const incident = (id: string, severity: Incident["severity"], status: Incident["status"]): Incident => ({
    id, severity, status, service: id, title: id, opened_at: "2026-01-01T00:10:00Z", correlation_id: `run-${id}`,
  });

  it("puts what needs a person first, then open by severity, then closed", () => {
    render(
      <Queue loaded selected={null} onSelect={vi.fn()} onDelete={vi.fn()} runs={[]}
        incidents={[incident("closed", "sev1", "mitigated"), incident("low", "sev3", "open"), incident("high", "sev1", "open")]} />,
    );
    expect(screen.getAllByRole("listitem").map((li) => li.textContent?.match(/high|low|closed/)?.[0])).toEqual(["high", "low", "closed"]);
  });
});
