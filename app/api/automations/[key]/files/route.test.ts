/**
 * Uploading a PDF to an automation: only someone signed in as Marcel or OpsLabs, only from Spiral
 * OS's own pages (a form on another site can't post here with their cookies), never past the size
 * cap (the body is dropped as it arrives), and only with both the file and which file it is.
 */
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  session: { status: "signed-in", user: { id: "u1", role: "owner" } } as { status: string; user?: { id: string; role: string } },
  uploads: [] as { automationKey: string; slot: string; filename: string; size: number }[],
  storage: true,
}));
vi.mock("@/lib/auth/session", () => ({
  getSession: async () => state.session,
  isManager: (u: { role: string }) => u.role === "owner" || u.role === "opslabs",
}));
vi.mock("@/lib/db", () => ({ getDb: async () => ({}) }));
vi.mock("@/lib/storage", () => ({ storageFromEnv: () => (state.storage ? {} : null) }));
vi.mock("@/lib/automations/files", () => ({
  uploadAutomationFile: async (_db: unknown, _s: unknown, i: { automationKey: string; slot: string; filename: string; bytes: Uint8Array }) => {
    state.uploads.push({ automationKey: i.automationKey, slot: i.slot, filename: i.filename, size: i.bytes.byteLength });
    return { ok: true, file: { key: i.slot, filename: i.filename, sizeBytes: i.bytes.byteLength, uploadedAt: "2026-12-15T19:00:00.000Z", uploadedBy: "Marcel" } };
  },
}));

const { POST } = await import("./route");

const form = (slot: string | null, bytes: number | null) => {
  const f = new FormData();
  if (slot !== null) f.set("slot", slot);
  if (bytes !== null) f.set("file", new File([new Uint8Array(bytes)], "Agreement.pdf", { type: "application/pdf" }));
  return f;
};
const call = (body: FormData, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }, key = "agent_documents") =>
  POST(new Request(`http://localhost/api/automations/${key}/files`, { method: "POST", body, headers }), { params: Promise.resolve({ key }) });

beforeEach(() => {
  state.session = { status: "signed-in", user: { id: "u1", role: "owner" } };
  state.uploads = [];
  state.storage = true;
});

it("keeps the file for Marcel or OpsLabs", async () => {
  for (const role of ["owner", "opslabs"]) {
    state.session = { status: "signed-in", user: { id: "u1", role } };
    const res = await call(form("park", 1000));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ file: { key: "park", filename: "Agreement.pdf", sizeBytes: 1000 } });
  }
  expect(state.uploads).toEqual([
    { automationKey: "agent_documents", slot: "park", filename: "Agreement.pdf", size: 1000 },
    { automationKey: "agent_documents", slot: "park", filename: "Agreement.pdf", size: 1000 },
  ]);
});

it("refuses someone signed out, and the rest of the team", async () => {
  state.session = { status: "signed-out" };
  expect((await call(form("park", 10))).status).toBe(401);
  state.session = { status: "signed-in", user: { id: "u2", role: "team" } };
  const res = await call(form("park", 10));
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: "Only Marcel or OpsLabs can add files to automations." });
  expect(state.uploads).toEqual([]);
});

it("only takes uploads from Spiral OS's own pages", async () => {
  expect((await call(form("park", 10), { "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await call(form("park", 10), { origin: "https://evil.example", host: "localhost" })).status).toBe(403);
  expect((await call(form("park", 10), {})).status).toBe(403);
  // Browsers that don't send Sec-Fetch-Site still send Origin.
  expect((await call(form("park", 10), { origin: "http://localhost", host: "localhost" })).status).toBe(200);
  expect((await call(form("park", 10), { origin: "https://os.spiralny.com", "x-forwarded-host": "os.spiralny.com", host: "internal:8080" })).status).toBe(200);
});

it("drops a body past the cap, and asks for what's missing", async () => {
  const big = await call(form("park", 3 * 1024 * 1024));
  expect(big.status).toBe(413);
  expect((await big.json()).error).toContain("a file can be at most 2 MB");
  expect((await call(form(null, 10))).status).toBe(400);
  expect((await call(form("Not A Key!", 10))).status).toBe(400);
  expect((await call(form("park", null))).status).toBe(400);
  expect((await call(form("park", 10), undefined, "../etc")).status).toBe(404);
  expect(state.uploads).toEqual([]);
});

it("says so when this server can't keep files", async () => {
  state.storage = false;
  expect((await call(form("park", 10))).status).toBe(501);
});
