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
  root = fs.mkdtempSync(path.join(os.tmpdir(), "op-orgs-"));
  const config = loadConfig({ OPENPORTRAIT_DATA_ROOT: root, WEB_DIR: path.join(root, "web") });
  fs.mkdirSync(config.galleriesDir, { recursive: true });
  app = await buildApp({ config, startBackground: false, setupCode: null, logger: false });
  const res = await app.inject({ method: "POST", url: "/api/studio/setup", payload: { studioName: "Harbor Light Studio", ownerName: "Pat", email: "pat@example.com", password: "correct horse battery", timezone: "America/Chicago" } });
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

const typeId = async () => (await staff("GET", "/shoot-types")).body.types[0].id as string;

describe("companies and subjects", () => {
  it("keeps a company name whole and never splits it into first and last name", async () => {
    const co = await staff("POST", "/households", { name: "Harbor Light Legal, P.A.", kind: "company" });
    expect(co.status).toBe(201);
    expect(co.body.name).toBe("Harbor Light Legal, P.A.");
    expect(co.body.kind).toBe("company");
    const found = await staff("GET", "/households?q=harbor&kind=company");
    expect(found.body.items.map((h: { name: string }) => h.name)).toEqual(["Harbor Light Legal, P.A."]);
    expect((await staff("GET", "/households?q=harbor&kind=family")).body.items).toHaveLength(0);
  });

  it("books a company shoot with a responsible person and a different subject", async () => {
    const co = (await staff("POST", "/households", { name: "Harbor Light Legal, P.A.", kind: "company" })).body;
    const mary = (await staff("POST", "/contacts", { firstName: "Mary Beth", lastName: "Demo", email: "mb@example.com" })).body;
    await staff("PUT", `/households/${co.id}/members/${mary.id}`);
    const r = await staff("POST", "/shoots", {
      primaryContactId: mary.id,
      shootTypeId: await typeId(),
      householdId: co.id,
      subjects: [{ name: "Jake Sample", email: "jake@example.com" }],
    });
    expect(r.status).toBe(201);
    const s = r.body.shoot;
    expect(s.subject).toBe("Jake Sample");
    expect(s.primary.name).toBe("Mary Beth Demo");
    expect(s.organisation).toEqual({ id: co.id, name: "Harbor Light Legal, P.A.", kind: "company" });
    expect(s.contacts.map((c: { name: string; role: string }) => [c.name, c.role])).toEqual([["Jake Sample", "subject"]]);
    expect(s.folder?.path ?? "").not.toContain("Harbor");
    // Jake is a real contact now, with his own name fields.
    const jake = (await staff("GET", "/contacts?q=jake")).body.items[0];
    expect([jake.firstName, jake.lastName, jake.company]).toEqual(["Jake", "Sample", null]);
  });

  it("labels several subjects, reuses a contact matched by email, and refuses a bad organisation", async () => {
    const mary = (await staff("POST", "/contacts", { firstName: "Mary Beth", lastName: "Demo", email: "mb@example.com" })).body;
    const type = await typeId();
    const r = await staff("POST", "/shoots", { primaryContactId: mary.id, shootTypeId: type, subjects: [{ name: "A One", email: "a@example.com" }, { name: "B Two" }, { name: "C Three" }] });
    expect(r.body.shoot.subject).toBe("A One + 2 more");
    const again = await staff("POST", "/shoots", { primaryContactId: mary.id, shootTypeId: type, subjects: [{ name: "Someone Else", email: "a@example.com" }] });
    expect(again.body.shoot.subject).toBe("A One");
    expect((await staff("GET", "/contacts?q=a@example.com")).body.total).toBe(1);
    const bad = await staff("POST", "/shoots", { primaryContactId: mary.id, shootTypeId: type, householdId: "nope" });
    expect(bad.status).toBe(404);
  });

  it("leaves a plain one-person shoot exactly as before", async () => {
    const p = (await staff("POST", "/contacts", { firstName: "Pat", lastName: "Demo", email: "p@example.com" })).body;
    const s = (await staff("POST", "/shoots", { primaryContactId: p.id, shootTypeId: await typeId() })).body.shoot;
    expect(s.subject).toBe("Pat Demo");
    expect(s.organisation).toBeNull();
    expect(s.contacts).toEqual([]);
  });
});
