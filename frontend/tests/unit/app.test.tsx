import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../src/App.tsx";
import { Blast } from "../../src/components/Blast.tsx";
import { Launcher } from "../../src/components/console/Rail.tsx";
import { problem } from "../../src/components/SignIn.tsx";
import { ToastProvider } from "../../src/components/ui.tsx";
import { api } from "../../src/lib/api.ts";
import { ACCEPTED, TOURED } from "../../src/lib/onboarding.ts";
import { SIDEBAR_COLLAPSED } from "../../src/lib/preferences.ts";
import { clearToken, getToken, saveToken } from "../../src/lib/session.ts";
import type { Incident } from "../../src/types/api.ts";

// jsdom has no modal dialogs and no scrolling; the app only needs these to exist.
HTMLDialogElement.prototype.showModal = function () { this.open = true; };
HTMLDialogElement.prototype.close = function () { this.open = false; };
window.scrollTo = vi.fn();

const incident = (id = "inc-1", service = "inventory-worker"): Incident => ({
  id, service, severity: "sev2", status: "open", title: "Memory leak", opened_at: "2026-01-01T00:10:00Z", correlation_id: `run-${id}`,
});

interface Backend { required?: boolean; accounts?: Record<string, string>; incidents?: Incident[] }

/** A stand-in for the API that records what it was sent. */
function fakeBackend({ required = false, accounts = {}, incidents = [] }: Backend = {}) {
  const seen: { call: string; auth: string | null }[] = [];
  const sessions = new Map<string, string>();
  let revoked = false;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = url.replace(/^\/api/, "");
    const method = init?.method ?? "GET";
    const auth = new Headers(init?.headers).get("authorization");
    seen.push({ call: `${method} ${path}`, auth });
    const user = auth ? sessions.get(auth.replace("Bearer ", "")) : undefined;
    if (path === "/health") return json({ status: "ok", mode: "mock" });
    if (path === "/auth/session") return json({ required, username: user ?? null });
    if (path === "/auth/signin" || path === "/auth/signup") {
      const body = JSON.parse(String(init?.body)) as { username: string; password: string };
      if (path === "/auth/signin" && accounts[body.username] !== body.password) return json({ detail: "wrong username or password" }, 401);
      accounts[body.username] = body.password;
      sessions.set(`tok-${body.username}`, body.username);
      return json({ token: `tok-${body.username}`, username: body.username }, path === "/auth/signup" ? 201 : 200);
    }
    if (path === "/auth/signout") return new Response(null, { status: 204 });
    if (required && (!user || revoked)) return json({ detail: "sign in to continue" }, 401);
    if (path.startsWith("/incidents?")) return json(incidents);
    if (path.startsWith("/triage?") || path.startsWith("/audit?")) return json([]);
    if (path === "/guardrails") return json([]);
    if (path === "/scenarios") return json({ scenarios: [{ id: "memory_leak", service: "inventory-worker" }], profiles: ["clean", "hard"] });
    if (method === "POST" && path.startsWith("/simulate/")) {
      const made = incident("inc-new");
      incidents.push(made);
      return json(made, 201);
    }
    if (method === "DELETE") {
      incidents.splice(incidents.findIndex((i) => `/incidents/${i.id}` === path), 1);
      return new Response(null, { status: 204 });
    }
    return json({ detail: `not stubbed: ${path}` }, 404);
  });
  return { seen, revoke: () => (revoked = true) };
}

const renderApp = () => render(<ToastProvider><App /></ToastProvider>);
const aside = () => document.querySelector("aside") as HTMLElement;

beforeEach(() => {
  localStorage.clear();
  clearToken();
  localStorage.setItem(ACCEPTED, "1");
  localStorage.setItem(TOURED, "1");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.scrollTo = vi.fn();
});

describe("sign in", () => {
  it("checks the rules before asking the server", () => {
    expect(problem("up", "ab", "long enough")).toMatch(/3 to 32/);
    expect(problem("up", "valid.name", "short")).toMatch(/8 characters/);
    expect(problem("up", "valid.name", "long enough")).toBeNull();
    expect(problem("in", "", "")).toMatch(/Enter your username/);
  });

  it("asks a hosted server's visitors to sign in, says so when the password is wrong, then lets them in", async () => {
    const backend = fakeBackend({ required: true, accounts: { priya: "correct horse" } });
    renderApp();
    await screen.findByRole("heading", { name: "Sign in" });
    expect(await screen.findByRole("status", { name: "Backend" })).toBeDefined(); // health is open to everyone
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "priya" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrong guess" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toBe("wrong username or password");
    expect(getToken()).toBeNull();

    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct horse" } });
    fireEvent.submit(screen.getByLabelText("Password").closest("form")!); // Enter in a field submits
    expect((await screen.findAllByText("priya")).length).toBeGreaterThan(0);
    expect(getToken()).toBe("tok-priya");
    await waitFor(() => expect(backend.seen.some((s) => s.call.startsWith("GET /incidents") && s.auth === "Bearer tok-priya")).toBe(true));
  });

  it("creates an account from the same screen", async () => {
    fakeBackend({ required: true });
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Create an account" }));
    expect(screen.getByRole("heading", { name: "Create an account" })).toBeDefined();
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "new.person" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "long enough" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(getToken()).toBe("tok-new.person"));
  });

  it("signs out from the sidebar, drops the token and shows nothing of the last person's", async () => {
    const backend = fakeBackend({ required: true, accounts: { priya: "correct horse" }, incidents: [incident()] });
    await api.signIn("priya", "correct horse").then((s) => saveToken(s.token));
    renderApp();
    expect((await screen.findAllByText("inventory-worker")).length).toBeGreaterThan(0);
    fireEvent.click(within(aside()).getByRole("button", { name: "Sign out" }));
    await screen.findByRole("heading", { name: "Sign in" });
    expect(getToken()).toBeNull();
    expect(screen.queryByText("inventory-worker")).toBeNull();
    expect(backend.seen.some((s) => s.call === "POST /auth/signout" && s.auth === "Bearer tok-priya")).toBe(true);
  });

  it("goes back to sign-in, with a reason, when the server stops knowing the session", async () => {
    const backend = fakeBackend({ required: true, accounts: { priya: "correct horse" }, incidents: [incident()] });
    await api.signIn("priya", "correct horse").then((s) => saveToken(s.token));
    renderApp();
    await screen.findAllByText("inventory-worker");
    backend.revoke();
    expect((await screen.findByText(/Your session ended/, {}, { timeout: 8000 })).textContent).toMatch(/accounts were reset/);
    expect(getToken()).toBeNull();
  }, 15_000);

  it("has no sign-in screen on a server that does not ask for one", async () => {
    fakeBackend({ incidents: [incident()] });
    renderApp();
    expect((await screen.findAllByText("inventory-worker")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  });
});

describe("sidebar", () => {
  it("keeps the help button beside the connection status at the bottom, not beside the title", async () => {
    fakeBackend();
    renderApp();
    await screen.findByRole("button", { name: "Collapse sidebar" });
    const bar = aside();
    expect(within(bar.firstElementChild as HTMLElement).queryByRole("button", { name: "Overview and tour" })).toBeNull();
    const footer = bar.lastElementChild as HTMLElement;
    expect(within(footer).getByRole("button", { name: "Overview and tour" })).toBeDefined();
    expect(within(footer).getByRole("status", { name: "Backend" })).toBeDefined();
  });

  it("collapses to a slim rail, remembers that after a reload, and expands again", async () => {
    fakeBackend({ incidents: [incident()] });
    const first = renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Collapse sidebar" }));
    expect(localStorage.getItem(SIDEBAR_COLLAPSED)).toBe("1");
    expect(first.container.firstElementChild?.className).toContain("lg:grid-cols-[64px_");
    // Everything stays reachable from the rail.
    const views = within(aside()).getByRole("navigation", { name: "Views" });
    expect(within(views).getByRole("button", { name: "Scorecard" })).toBeDefined();
    for (const name of ["Incidents", "New incident", "Overview and tour", "Expand sidebar"]) {
      expect(within(aside()).getByRole("button", { name })).toBeDefined();
    }
    expect(within(aside()).getByRole("status", { name: "Backend" }).textContent).toBe("Connected");

    first.unmount();
    const again = renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Expand sidebar" }));
    expect(again.container.firstElementChild?.className).toContain("lg:grid-cols-[256px_");
    expect(localStorage.getItem(SIDEBAR_COLLAPSED)).toBeNull();
    expect(screen.queryByRole("button", { name: "Expand sidebar" })).toBeNull();
  });

  it("switches views at once, with no cover sliding over the page", async () => {
    fakeBackend();
    const { container } = renderApp();
    const views = (await screen.findAllByRole("navigation", { name: "Views" }))[0]!;
    const tab = within(views).getByRole("button", { name: "Scorecard" });
    fireEvent.click(tab);
    expect(tab.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("heading", { level: 1, name: "Scorecard" })).toBeDefined();
    expect(container.querySelector("[aria-hidden='true'].fixed")).toBeNull();
    // The active pill is plain CSS, not an animated element that glides between tabs.
    expect(tab.className).not.toContain("transition");
    expect(tab.querySelector("span")).toBeNull();
  });
});

describe("new incidents", () => {
  it("announce themselves with a burst, then reveal the incident", async () => {
    fakeBackend();
    const { container } = renderApp();
    const go = await screen.findByRole<HTMLButtonElement>("button", { name: "Simulate incident" });
    await waitFor(() => expect(go.disabled).toBe(false)); // the fault list has loaded
    fireEvent.click(go);
    await waitFor(() => expect(container.querySelector("[data-blast]")).not.toBeNull());
    expect(container.querySelector("[data-blast]")?.getAttribute("aria-hidden")).toBe("true");
    expect(await screen.findByRole("heading", { level: 1, name: "Memory leak" })).toBeDefined();
  });

  it("tell the caller whether the incident is new, so only new ones get a burst", async () => {
    for (const [shown, fresh] of [[[], true], [[incident("inc-new")], false]] as const) {
      fakeBackend();
      const ready = vi.fn(async () => undefined);
      render(<ToastProvider><Launcher incidents={[...shown]} onReady={ready} /></ToastProvider>);
      const go = await screen.findByRole<HTMLButtonElement>("button", { name: "Simulate incident" });
      await waitFor(() => expect(go.disabled).toBe(false)); // the fault list has loaded
      fireEvent.click(go);
      await waitFor(() => expect(ready).toHaveBeenCalledWith("inc-new", fresh));
      cleanup();
    }
  });

  it("the burst is decoration only", () => {
    const { container } = render(<Blast onDone={vi.fn()} />);
    const root = container.querySelector("[data-blast]")!;
    expect(root.getAttribute("aria-hidden")).toBe("true");
    expect(root.className).toContain("pointer-events-none");
  });
});

describe("deleting incidents", () => {
  it("asks first, then removes the incident from the queue", async () => {
    const backend = fakeBackend({ incidents: [incident(), incident("inc-2", "payments-api")] });
    renderApp();
    const queue = (await screen.findAllByRole("list", { name: "Incident queue" }))[0]!;
    fireEvent.click(within(queue).getByRole("button", { name: "Delete payments-api incident" }));
    const prompt = within(queue).getByRole("group", { name: "Delete payments-api" });
    fireEvent.click(within(prompt).getByRole("button", { name: "Keep" }));
    expect(within(queue).queryByRole("group")).toBeNull();
    expect(backend.seen.some((s) => s.call.startsWith("DELETE"))).toBe(false);

    fireEvent.click(within(queue).getByRole("button", { name: "Delete payments-api incident" }));
    fireEvent.click(within(within(queue).getByRole("group")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(backend.seen.filter((s) => s.call === "DELETE /incidents/inc-2")).toHaveLength(1));
    await waitFor(() => expect(within(queue).queryByText("payments-api")).toBeNull());
    expect(await screen.findByText("Incident deleted")).toBeDefined();
    expect(within(queue).getByText("inventory-worker")).toBeDefined();
  });

  it("can also be done from the incident itself, and the trash is beside the row, not inside it", async () => {
    fakeBackend({ incidents: [incident()] });
    renderApp();
    const queue = (await screen.findAllByRole("list", { name: "Incident queue" }))[0]!;
    const trash = within(queue).getByRole("button", { name: "Delete inventory-worker incident" });
    expect(trash.parentElement?.closest("button")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Delete incident" }));
    fireEvent.click(within(await screen.findByRole("group", { name: "Delete inventory-worker" })).getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("heading", { name: /Break a service/ })).toBeDefined();
  });
});
