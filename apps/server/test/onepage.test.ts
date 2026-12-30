import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "@openportrait/config";
import { buildApp } from "../src/app.js";

let app: FastifyInstance;
let cookie: string;
let root: string;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "op-onepage-"));
  const config = loadConfig({ OPENPORTRAIT_DATA_ROOT: root, WEB_DIR: path.join(root, "web") });
  fs.mkdirSync(config.galleriesDir, { recursive: true });
  app = await buildApp({ config, startBackground: false, setupCode: null, logger: false });
  const res = await app.inject({ method: "POST", url: "/api/studio/setup", payload: { studioName: "Lumen Studio", ownerName: "Pat", email: "pat@example.com", password: "correct horse battery", timezone: "America/Chicago" } });
  cookie = `op_session=${res.cookies.find((c) => c.name === "op_session")!.value}`;
});
afterEach(async () => {
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const staff = async (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown) => {
  const r = await app.inject({ method, url: `/api/studio${url}`, payload: payload as object, headers: { cookie } });
  return { status: r.statusCode, body: r.body ? r.json() : null };
};
const pub = async (token: string) => {
  const r = await app.inject({ method: "GET", url: `/api/public/one-page/${token}` });
  return { status: r.statusCode, body: r.body ? r.json() : null };
};
const tokenOf = (link: string) => link.split("/p/")[1]!;

async function makeShoot() {
  const type = (await staff("GET", "/shoot-types")).body.types[0].id as string;
  const contactId = (await staff("POST", "/contacts", { firstName: "Jane", lastName: "Smith", email: "jane@example.com", phone: "555-0100" })).body.id as string;
  const id = (await staff("POST", "/shoots", { subject: "Smith wedding", shootTypeId: type, primaryContactId: contactId })).body.shoot.id as string;
  return { id, contactId };
}

describe("shoot One Page", () => {
  it("starts with both links off and gives each its own private address", async () => {
    const { id } = await makeShoot();
    const s = (await staff("GET", `/shoots/${id}/one-page`)).body;
    expect(s.client).toMatchObject({ on: false, link: null });
    expect(s.team).toMatchObject({ on: false, link: null });
    const on = (await staff("PUT", `/shoots/${id}/one-page/client`, { on: true })).body;
    expect(on.client.on).toBe(true);
    expect(on.team.on).toBe(false);
    expect(on.client.link).toContain("/p/");
    const team = (await staff("PUT", `/shoots/${id}/one-page/team`, { on: true })).body.team;
    expect(tokenOf(team.link)).not.toBe(tokenOf(on.client.link));
  });

  it("keeps money and notes off the team link until the studio turns them on", async () => {
    const { id, contactId } = await makeShoot();
    await staff("PATCH", `/shoots/${id}`, { notes: "<p>Gate code 4242</p>" });
    await staff("POST", "/orders", { kind: "invoice", contactId, shootId: id, title: "Smith wedding", lines: [{ description: "Coverage", quantity: 1, unitCents: 250000 }] });
    const team = (await staff("PUT", `/shoots/${id}/one-page/team`, { on: true })).body.team;
    const t = (await pub(tokenOf(team.link))).body;
    expect(t.orders).toBeUndefined();
    expect(t.notes).toBeUndefined();
    expect(t.contacts[0]).toMatchObject({ name: "Jane Smith", email: "jane@example.com" });
    const wider = (await staff("PUT", `/shoots/${id}/one-page/team`, { sections: ["schedule", "notes"] })).body.team;
    expect(wider.sections).toEqual(["schedule", "notes"]);
    const t2 = (await pub(tokenOf(team.link))).body;
    expect(t2.notes).toContain("Gate code");
    expect(t2.contacts).toBeUndefined();
  });

  it("shows the client their paperwork with private links, and the team none", async () => {
    const { id, contactId } = await makeShoot();
    const o = await staff("POST", "/orders", { kind: "invoice", contactId, shootId: id, title: "Smith wedding", lines: [{ description: "Coverage", quantity: 1, unitCents: 250000 }] });
    await staff("POST", `/orders/${o.body.id}/send`);
    await staff("POST", "/orders", { kind: "quote", contactId, shootId: id, title: "Draft only", lines: [{ description: "x", quantity: 1, unitCents: 100 }] });
    const client = (await staff("PUT", `/shoots/${id}/one-page/client`, { on: true })).body.client;
    const c = (await pub(tokenOf(client.link))).body;
    expect(c.audience).toBe("client");
    expect(c.orders).toHaveLength(1);
    expect(c.orders[0]).toMatchObject({ totalCents: 250000, balanceCents: 250000 });
    expect(c.orders[0].link).toContain("/o/");
    expect(c.contacts).toBeUndefined();
    expect(c.notes).toBeUndefined();

    await staff("PUT", `/shoots/${id}/one-page/team`, { on: true, sections: ["orders", "contracts", "questionnaires", "galleries"] });
    const team = (await staff("GET", `/shoots/${id}/one-page`)).body.team;
    const t = (await pub(tokenOf(team.link))).body;
    expect(t.audience).toBe("team");
    expect(t.orders[0].link).toBeNull();
  });

  it("stops working when switched off or given a new address, and says nothing about unknown links", async () => {
    const { id } = await makeShoot();
    const first = (await staff("PUT", `/shoots/${id}/one-page/client`, { on: true })).body.client.link as string;
    expect((await pub(tokenOf(first))).status).toBe(200);
    const second = (await staff("PUT", `/shoots/${id}/one-page/client`, { regenerate: true })).body.client.link as string;
    expect(second).not.toBe(first);
    expect((await pub(tokenOf(first))).status).toBe(404);
    expect((await pub(tokenOf(second))).status).toBe(200);
    await staff("PUT", `/shoots/${id}/one-page/client`, { on: false });
    expect((await pub(tokenOf(second))).status).toBe(404);
    expect((await pub("nope")).status).toBe(404);
  });

  it("only signed-in staff can change it, and rejects unknown sections and cancelled shoots", async () => {
    const { id } = await makeShoot();
    const anon = await app.inject({ method: "PUT", url: `/api/studio/shoots/${id}/one-page/client`, payload: { on: true } });
    expect(anon.statusCode).toBe(401);
    expect((await staff("PUT", `/shoots/${id}/one-page/client`, { sections: ["schedule", "passwords"] })).status).toBe(400);
    expect((await staff("PUT", `/shoots/${id}/one-page/everyone`, { on: true })).status).toBe(404);
    expect((await staff("PUT", `/shoots/nope/one-page/client`, { on: true })).status).toBe(404);
    const link = (await staff("PUT", `/shoots/${id}/one-page/client`, { on: true })).body.client.link as string;
    await staff("PATCH", `/shoots/${id}`, { status: "cancelled" });
    expect((await pub(tokenOf(link))).status).toBe(404);
  });
});
