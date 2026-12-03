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

  it("bills a company shoot to the company with the arranging person as the attention line", async () => {
    const co = (await staff("POST", "/households", { name: "Harbor Light Legal, P.A.", kind: "company", addressLine1: "1 Wharf St", city: "Portland", region: "ME" })).body;
    const mary = (await staff("POST", "/contacts", { firstName: "Mary Beth", lastName: "Demo", email: "mb@example.com" })).body;
    const shoot = (await staff("POST", "/shoots", { primaryContactId: mary.id, shootTypeId: await typeId(), householdId: co.id, subjects: [{ name: "Jake Sample" }] })).body.shoot;

    const q = (await staff("POST", "/orders", { kind: "quote", contactId: mary.id, shootId: shoot.id, title: "Headshots", lines: [{ description: "Session", unitCents: 10_000 }] })).body;
    expect(q.billedTo).toBe("Harbor Light Legal, P.A.");
    expect(q.contactName).toBe("Mary Beth Demo");
    await staff("POST", `/orders/${q.id}/send`);
    const view = await app.inject({ method: "GET", url: `/api/public/order/${q.token}` });
    expect(view.json()).toMatchObject({ billedTo: "Harbor Light Legal, P.A.", contactName: "Mary Beth Demo" });

    const tpl = (await staff("POST", "/contract-templates", { name: "T", body: "For {{client.name}}, Attn: {{client.attn}}. Org {{client.organisation}}. At {{client.address}}. Subject {{shoot.subject}}." })).body.id;
    const c = (await staff("POST", "/contracts", { contactId: mary.id, templateId: tpl, shootId: shoot.id })).body;
    expect(c.billedTo).toBe("Harbor Light Legal, P.A.");
    expect(c.body).toContain("For Harbor Light Legal, P.A., Attn: Mary Beth Demo. Org Harbor Light Legal, P.A.. At 1 Wharf St, Portland, ME. Subject Jake Sample.");
  });

  it("leaves a person's quote and a family's shoot billed to the person", async () => {
    const fam = (await staff("POST", "/households", { name: "Rivera", kind: "family" })).body;
    const p = (await staff("POST", "/contacts", { firstName: "Ana", lastName: "Rivera", email: "ana@example.com" })).body;
    const shoot = (await staff("POST", "/shoots", { primaryContactId: p.id, shootTypeId: await typeId(), householdId: fam.id })).body.shoot;
    const q = (await staff("POST", "/orders", { kind: "quote", contactId: p.id, shootId: shoot.id, title: "Family", lines: [{ description: "Session", unitCents: 10_000 }] })).body;
    expect(q.billedTo).toBeNull();
    const plain = (await staff("POST", "/orders", { kind: "quote", contactId: p.id, title: "No shoot", lines: [{ description: "Print", unitCents: 1_000 }] })).body;
    expect(plain.billedTo).toBeNull();
  });

  describe("tidy companies", () => {
    it("suggests companies from typed company names and misnamed contacts, changing nothing until approved", async () => {
      const a = (await staff("POST", "/contacts", { firstName: "Mary Beth", lastName: "Demo", email: "mb@example.com", company: "Harbor Light Legal, P.A." })).body;
      const b = (await staff("POST", "/contacts", { firstName: "Jake", lastName: "Sample", company: "harbor light legal, p.a." })).body;
      const bad = (await staff("POST", "/contacts", { firstName: "Dockside", lastName: "Dental Associates, LLC" })).body;
      await staff("POST", "/contacts", { firstName: "Pat", lastName: "Plain", email: "pat@example.com" });

      const s = (await staff("GET", "/households/tidy")).body;
      expect(s.groups).toHaveLength(1);
      expect(s.groups[0].name).toBe("Harbor Light Legal, P.A.");
      expect(s.groups[0].contacts.map((c: { id: string }) => c.id).sort()).toEqual([a.id, b.id].sort());
      expect(s.misnamed.map((m: { contact: { id: string } }) => m.contact.id)).toEqual([bad.id]);
      expect((await staff("GET", `/contacts/${a.id}`)).body.household).toBeNull();

      const done = (
        await staff("POST", "/households/tidy", {
          actions: [
            { type: "group", name: "Harbor Light Legal, P.A.", contactIds: [a.id, b.id] },
            { type: "misnamed", name: "Dockside Dental Associates, LLC", contactId: bad.id },
          ],
        })
      ).body;
      expect(done).toEqual({ companiesCreated: 2, peopleMoved: 2, converted: 1, skipped: 0 });
      expect((await staff("GET", `/contacts/${a.id}`)).body.household.name).toBe("Harbor Light Legal, P.A.");
      const fixed = (await staff("GET", `/contacts/${bad.id}`)).body;
      expect([fixed.firstName, fixed.lastName, fixed.company]).toEqual(["", "", "Dockside Dental Associates, LLC"]);
      expect((await staff("GET", "/households/tidy")).body).toEqual({ groups: [], misnamed: [] });
    });

    it("skips anyone who joined a company since the list was made, reuses an existing company, and needs sign-in", async () => {
      const co = (await staff("POST", "/households", { name: "Harbor Light Legal, P.A.", kind: "company" })).body;
      const a = (await staff("POST", "/contacts", { firstName: "Mary Beth", lastName: "Demo", company: "Harbor Light Legal, P.A." })).body;
      const b = (await staff("POST", "/contacts", { firstName: "Jake", lastName: "Sample", company: "Harbor Light Legal, P.A." })).body;
      expect((await staff("GET", "/households/tidy")).body.groups[0].existingId).toBe(co.id);
      await staff("PUT", `/households/${co.id}/members/${b.id}`);
      const done = (await staff("POST", "/households/tidy", { actions: [{ type: "group", name: "Harbor Light Legal, P.A.", contactIds: [a.id, b.id] }] })).body;
      expect(done).toEqual({ companiesCreated: 0, peopleMoved: 1, converted: 0, skipped: 1 });
      expect((await staff("GET", `/households/${co.id}`)).body.members).toHaveLength(2);
      expect((await staff("POST", "/households/tidy", { actions: [] })).status).toBe(400);
      const anon = await app.inject({ method: "GET", url: "/api/studio/households/tidy" });
      expect(anon.statusCode).toBeGreaterThanOrEqual(401);
    });
  });
});

describe("clients list shows companies", () => {
  it("lists companies with their people, filters people by company, and leaves families out of the company view", async () => {
    const co = (await staff("POST", "/households", { name: "Harbor Light Legal, P.A.", kind: "company" })).body;
    const fam = (await staff("POST", "/households", { name: "The Sample family", kind: "family" })).body;
    const mary = (await staff("POST", "/contacts", { firstName: "Mary", lastName: "Sample" })).body;
    const kid = (await staff("POST", "/contacts", { firstName: "Kid", lastName: "Sample" })).body;
    await staff("POST", "/contacts", { firstName: "Solo", lastName: "Person" });
    await staff("PUT", `/households/${co.id}/members/${mary.id}`);
    await staff("PUT", `/households/${fam.id}/members/${kid.id}`);

    const cos = (await staff("GET", "/households/overview?kind=company")).body;
    expect(cos.total).toBe(1);
    expect(cos.items[0]).toMatchObject({ name: "Harbor Light Legal, P.A.", memberCount: 1 });
    expect(cos.items[0].members[0].name).toContain("Mary");
    expect((await staff("GET", "/households/overview?kind=company&q=nomatch")).body.items).toHaveLength(0);
    expect((await staff("GET", "/households/overview")).body.total).toBe(2);

    const people = (await staff("GET", "/contacts?kind=company")).body;
    expect(people.items.map((c: { id: string }) => c.id)).toEqual([mary.id]);
    expect(people.items[0].organisation).toMatchObject({ name: "Harbor Light Legal, P.A.", kind: "company" });
    expect((await staff("GET", "/contacts")).body.total).toBe(3);
    expect((await staff("GET", "/contacts?kind=bogus")).status).toBe(400);
  });
});
