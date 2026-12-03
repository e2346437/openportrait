import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { tables } from "@openportrait/db";
import { displayName, logActivity } from "./contacts.js";
import { DomainError, newId, notFound, type ServiceContext } from "./context.js";

const { household, contact } = tables;

const cleanName = (n: string | undefined): string => {
  const t = (n ?? "").trim().slice(0, 120);
  if (!t) throw new DomainError("invalid", "Give the household a name.");
  return t;
};

function contactRow(ctx: ServiceContext, id: string) {
  const c = ctx.db.select().from(contact).where(eq(contact.id, id)).get();
  if (!c) throw notFound("Contact");
  return c;
}

export type HouseholdKind = "family" | "company";

export interface HouseholdInput {
  name?: string;
  kind?: HouseholdKind;
  email?: string | null;
  phone?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  region?: string | null;
  postalCode?: string | null;
  country?: string | null;
  notes?: string | null;
}

const OPTIONAL = ["email", "phone", "addressLine1", "addressLine2", "city", "region", "postalCode", "country", "notes"] as const;

function cleanFields(input: HouseholdInput) {
  const out: Partial<typeof household.$inferInsert> = {};
  for (const k of OPTIONAL) {
    if (input[k] === undefined) continue;
    const t = (input[k] ?? "").trim();
    out[k] = t === "" ? null : k === "email" ? t.toLowerCase() : t;
  }
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw new DomainError("invalid", "Enter a valid email address.");
  if (input.kind !== undefined) {
    if (input.kind !== "family" && input.kind !== "company") throw new DomainError("invalid", "Choose family or company.");
    out.kind = input.kind;
  }
  return out;
}

/** Makes a family or company. The name is stored exactly as typed; it is never split into first and last name. */
export function createHousehold(ctx: ServiceContext, input: HouseholdInput & { name: string }) {
  const id = newId();
  ctx.db.insert(household).values({ ...cleanFields(input), id, name: cleanName(input.name) }).run();
  return getHousehold(ctx, id);
}

export function updateHousehold(ctx: ServiceContext, id: string, input: HouseholdInput) {
  getHousehold(ctx, id);
  const patch = cleanFields(input);
  if (input.name !== undefined) patch.name = cleanName(input.name);
  if (Object.keys(patch).length) ctx.db.update(household).set(patch).where(eq(household.id, id)).run();
  return getHousehold(ctx, id);
}

/** Finds families and companies by name, for the "who is this for" search. */
export function searchHouseholds(ctx: ServiceContext, q: string, kind?: HouseholdKind) {
  const term = q.trim().replace(/[\\%_]/g, (m) => `\\${m}`);
  const conds = [term ? sql`${household.name} like ${`%${term}%`} escape '\\'` : sql`1=1`, ...(kind ? [eq(household.kind, kind)] : [])];
  return ctx.db.select({ id: household.id, name: household.name, kind: household.kind }).from(household).where(and(...conds)).orderBy(asc(sql`lower(${household.name})`)).limit(8).all();
}

/** Puts a person in a given family or company (moving them out of any other). */
export function addToHousehold(ctx: ServiceContext, contactId: string, householdId: string) {
  const me = contactRow(ctx, contactId);
  const h = getHousehold(ctx, householdId);
  if (me.householdId === householdId) return h;
  ctx.db.update(contact).set({ householdId, updatedAt: new Date() }).where(eq(contact.id, contactId)).run();
  if (me.householdId) dropIfEmpty(ctx, me.householdId);
  logActivity(ctx, { contactId, kind: "contact.household", summary: `Added to ${h.name}` });
  return getHousehold(ctx, householdId);
}

/** A household and the people in it. */
export function getHousehold(ctx: ServiceContext, id: string) {
  const h = ctx.db.select().from(household).where(eq(household.id, id)).get();
  if (!h) throw notFound("Household");
  const members = ctx.db.select().from(contact).where(and(eq(contact.householdId, id), isNull(contact.archivedAt))).orderBy(asc(contact.firstName), asc(contact.lastName)).all();
  return { id: h.id, name: h.name, kind: h.kind, email: h.email, phone: h.phone, addressLine1: h.addressLine1, addressLine2: h.addressLine2, city: h.city, region: h.region, postalCode: h.postalCode, country: h.country, notes: h.notes, members: members.map((m) => ({ id: m.id, name: displayName(m), email: m.email, phone: m.phone })) };
}

export function renameHousehold(ctx: ServiceContext, id: string, name: string) {
  getHousehold(ctx, id);
  ctx.db.update(household).set({ name: cleanName(name) }).where(eq(household.id, id)).run();
  return getHousehold(ctx, id);
}

/** Households nobody is in any more are removed, so the list never fills with empty ones. */
function dropIfEmpty(ctx: ServiceContext, householdId: string | null) {
  if (!householdId) return;
  const n = ctx.db.select({ n: sql<number>`count(*)` }).from(contact).where(eq(contact.householdId, householdId)).get()?.n ?? 0;
  if (n === 0) ctx.db.delete(household).where(eq(household.id, householdId)).run();
}

/**
 * Puts a contact in the same household as another contact, making one (named after them) if that contact has none yet.
 * A contact is in at most one household, so joining a different one moves them.
 */
export function joinHouseholdOf(ctx: ServiceContext, contactId: string, otherId: string) {
  if (contactId === otherId) throw new DomainError("invalid", "Choose someone else.");
  const me = contactRow(ctx, contactId);
  const other = contactRow(ctx, otherId);
  let id = other.householdId;
  if (!id) {
    id = newId();
    const surname = other.lastName.trim() || me.lastName.trim();
    ctx.db.insert(household).values({ id, name: surname ? `${surname} household` : `${displayName(other)} household` }).run();
    ctx.db.update(contact).set({ householdId: id, updatedAt: new Date() }).where(eq(contact.id, otherId)).run();
  }
  const before = me.householdId;
  ctx.db.update(contact).set({ householdId: id, updatedAt: new Date() }).where(eq(contact.id, contactId)).run();
  if (before && before !== id) dropIfEmpty(ctx, before);
  const h = getHousehold(ctx, id);
  logActivity(ctx, { contactId, kind: "contact.household", summary: `Added to ${h.name}` });
  return h;
}

/** Takes a contact out of their household. */
export function leaveHousehold(ctx: ServiceContext, contactId: string) {
  const me = contactRow(ctx, contactId);
  if (!me.householdId) return { ok: true };
  ctx.db.update(contact).set({ householdId: null, updatedAt: new Date() }).where(eq(contact.id, contactId)).run();
  dropIfEmpty(ctx, me.householdId);
  return { ok: true };
}

/** Companies and families for the Clients list: name, how many active people, and the first few of them. */
export function listOrganisations(ctx: ServiceContext, query: { q?: string; kind?: HouseholdKind; limit?: number } = {}) {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
  const term = (query.q ?? "").trim().replace(/[\\%_]/g, (m) => `\\${m}`);
  const conds = [term ? sql`${household.name} like ${`%${term}%`} escape '\\'` : sql`1=1`, ...(query.kind ? [eq(household.kind, query.kind)] : [])];
  const where = and(...conds);
  const total = ctx.db.select({ n: sql<number>`count(*)` }).from(household).where(where).get()?.n ?? 0;
  const rows = ctx.db.select().from(household).where(where).orderBy(asc(sql`lower(${household.name})`)).limit(limit).all();
  const items = rows.map((h) => {
    const members = ctx.db.select().from(contact).where(and(eq(contact.householdId, h.id), isNull(contact.archivedAt))).orderBy(asc(contact.firstName), asc(contact.lastName)).all();
    return { id: h.id, name: h.name, kind: h.kind, email: h.email, phone: h.phone, memberCount: members.length, members: members.slice(0, 3).map((m) => ({ id: m.id, name: displayName(m) })) };
  });
  return { total, items };
}
