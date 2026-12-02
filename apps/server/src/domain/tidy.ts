import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { tables } from "@openportrait/db";
import { displayName, logActivity } from "./contacts.js";
import { DomainError, newId, type ServiceContext } from "./context.js";

const { contact, household } = tables;

/** True when a typed name reads like a business rather than a person. Only used to suggest, never to decide. */
export function looksLikeCompany(text: string): boolean {
  const t = text.trim();
  if (t.length < 3) return false;
  if (/[,&]|\b\d/.test(t)) return true;
  return /\b(inc|llc|llp|ltd|co|corp|corporation|company|p\.?a\.?|p\.?c\.?|pllc|associates|group|partners|studio|bank|church|school|dental|law|legal)\.?$/i.test(t);
}

export interface TidyGroup {
  type: "group";
  /** The company name as most often typed (original capitalisation of the first one found). */
  name: string;
  contacts: Array<{ id: string; name: string; email: string | null }>;
  /** A company already saved under this name, if any. People are added to it instead of making another. */
  existingId: string | null;
}

export interface TidyMisnamed {
  type: "misnamed";
  contact: { id: string; name: string; email: string | null };
  /** What the name fields say, which becomes the company's name. */
  name: string;
}

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * What could be tidied. Nothing is changed by looking:
 * - people who share a typed company name and are in no family or company yet,
 * - contacts whose first and last name together read like a company and who have no company text.
 */
export function tidySuggestions(ctx: ServiceContext): { groups: TidyGroup[]; misnamed: TidyMisnamed[] } {
  const rows = ctx.db.select().from(contact).where(isNull(contact.archivedAt)).orderBy(asc(sql`lower(${contact.lastName})`), asc(sql`lower(${contact.firstName})`)).all();
  const companies = ctx.db.select({ id: household.id, name: household.name }).from(household).where(eq(household.kind, "company")).all();
  const byName = new Map(companies.map((c) => [norm(c.name), c.id]));

  const groups = new Map<string, TidyGroup>();
  const misnamed: TidyMisnamed[] = [];
  for (const c of rows) {
    const company = (c.company ?? "").trim();
    const person = { id: c.id, name: displayName(c), email: c.email };
    if (company && !c.householdId) {
      const key = norm(company);
      const g = groups.get(key) ?? { type: "group" as const, name: company, contacts: [], existingId: byName.get(key) ?? null };
      g.contacts.push(person);
      groups.set(key, g);
    } else if (!company && !c.householdId) {
      const full = `${c.firstName} ${c.lastName}`.trim();
      if (full && c.lastName.trim() && looksLikeCompany(full)) misnamed.push({ type: "misnamed", contact: person, name: full });
    }
  }
  return { groups: [...groups.values()], misnamed };
}

export type TidyAction = { type: "group"; name: string; contactIds: string[] } | { type: "misnamed"; name: string; contactId: string };

function companyNamed(ctx: ServiceContext, name: string): string {
  const key = norm(name);
  const hit = ctx.db.select({ id: household.id, name: household.name }).from(household).where(eq(household.kind, "company")).all().find((h) => norm(h.name) === key);
  if (hit) return hit.id;
  const id = newId();
  ctx.db.insert(household).values({ id, name: name.trim().slice(0, 120), kind: "company" }).run();
  return id;
}

/**
 * Applies only what was approved. Each person is re-checked at the moment of the change: someone who has since joined a
 * family or company, or was archived, is left alone and reported as skipped.
 */
export function applyTidy(ctx: ServiceContext, actions: TidyAction[]) {
  if (!actions.length) throw new DomainError("invalid", "Choose at least one change.");
  if (actions.length > 200) throw new DomainError("invalid", "That is too many at once. Do up to 200 at a time.");
  const result = { companiesCreated: 0, peopleMoved: 0, converted: 0, skipped: 0 };
  ctx.db.transaction(() => {
    for (const a of actions) {
      const name = a.name.trim();
      if (!name) throw new DomainError("invalid", "A company needs a name.");
      const ids = a.type === "group" ? a.contactIds : [a.contactId];
      const people = ids
        .map((id) => ctx.db.select().from(contact).where(and(eq(contact.id, id), isNull(contact.archivedAt))).get())
        .filter((c): c is NonNullable<typeof c> => !!c && !c.householdId);
      result.skipped += ids.length - people.length;
      if (!people.length) continue;
      const before = ctx.db.select({ n: sql<number>`count(*)` }).from(household).get()?.n ?? 0;
      const companyId = companyNamed(ctx, name);
      if ((ctx.db.select({ n: sql<number>`count(*)` }).from(household).get()?.n ?? 0) > before) result.companiesCreated++;
      for (const p of people) {
        if (a.type === "group") {
          ctx.db.update(contact).set({ householdId: companyId, updatedAt: new Date() }).where(eq(contact.id, p.id)).run();
          result.peopleMoved++;
          logActivity(ctx, { contactId: p.id, kind: "contact.household", summary: `Added to ${name}` });
        } else {
          // The contact IS the company: its name moves to the Company field and the person's name fields are cleared.
          ctx.db.update(contact).set({ firstName: "", lastName: "", company: name, householdId: companyId, updatedAt: new Date() }).where(eq(contact.id, p.id)).run();
          result.converted++;
          logActivity(ctx, { contactId: p.id, kind: "contact.tidied", summary: `Name moved to the company field: ${name}` });
        }
      }
    }
  });
  return result;
}
