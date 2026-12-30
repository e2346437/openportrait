import crypto from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { tables } from "@openportrait/db";
import { displayName } from "./contacts.js";
import { DomainError, linkTo, notFound, type ServiceContext } from "./context.js";
import { safeRich } from "./richtext.js";
import { listOrders } from "./orders.js";
import { listRunSheet } from "./runsheet.js";

const { shoot, shootEvent, shootContact, contact, shootOnePage, order, contract, questionnaire, gallery } = tables;

/**
 * The One Page: one private link per audience that gathers a shoot's essentials. The studio picks, per shoot and
 * per link, which sections show. Only the studio's own signed-in staff can change the choices; the links themselves
 * only ever read. The team link never carries the client's private order, contract or questionnaire links.
 */
export const SECTIONS = ["schedule", "run_sheet", "contacts", "orders", "contracts", "questionnaires", "galleries", "notes"] as const;
export type Section = (typeof SECTIONS)[number];
export type Audience = "client" | "team";

export const SECTION_LABELS: Record<Section, string> = {
  schedule: "Dates and places",
  run_sheet: "Run sheet",
  contacts: "People and contact details",
  orders: "Quotes and invoices",
  contracts: "Contracts",
  questionnaires: "Questionnaires",
  galleries: "Galleries",
  notes: "Shoot notes",
};

/** What a new link shows until the studio changes it. Money and notes stay off the team link. */
export const DEFAULT_SECTIONS: Record<Audience, Section[]> = {
  client: ["schedule", "orders", "contracts", "questionnaires", "galleries"],
  team: ["schedule", "run_sheet", "contacts", "contracts", "questionnaires", "galleries"],
};

const isSection = (v: unknown): v is Section => typeof v === "string" && (SECTIONS as readonly string[]).includes(v);
const clean = (list: unknown[] | null | undefined, audience: Audience): Section[] => {
  if (!list) return DEFAULT_SECTIONS[audience];
  const keep = new Set(list.filter(isSection));
  return SECTIONS.filter((s) => keep.has(s));
};

function shootRow(ctx: ServiceContext, id: string) {
  const row = ctx.db.select().from(shoot).where(eq(shoot.id, id)).get();
  if (!row) throw notFound("Shoot");
  return row;
}
const rowFor = (ctx: ServiceContext, shootId: string) => ctx.db.select().from(shootOnePage).where(eq(shootOnePage.shootId, shootId)).get();
const newToken = () => crypto.randomBytes(24).toString("base64url");

function ensureRow(ctx: ServiceContext, shootId: string) {
  shootRow(ctx, shootId);
  if (!rowFor(ctx, shootId)) ctx.db.insert(shootOnePage).values({ shootId }).onConflictDoNothing().run();
  return rowFor(ctx, shootId)!;
}

/** The studio's view of both links: whether each is on, its address, and the sections it shows. */
export function getSettings(ctx: ServiceContext, shootId: string) {
  shootRow(ctx, shootId);
  const r = rowFor(ctx, shootId);
  const side = (audience: Audience) => {
    const token = (audience === "client" ? r?.clientToken : r?.teamToken) ?? null;
    return { on: !!token, link: token ? linkTo(ctx, `/p/${token}`) : null, sections: clean(audience === "client" ? r?.clientSections : r?.teamSections, audience) };
  };
  return { client: side("client"), team: side("team"), sections: SECTIONS.map((key) => ({ key, label: SECTION_LABELS[key] })) };
}

export function updateSettings(ctx: ServiceContext, shootId: string, audience: Audience, input: { on?: boolean; regenerate?: boolean; sections?: string[] }) {
  const r = ensureRow(ctx, shootId);
  const tokenCol = audience === "client" ? "clientToken" : "teamToken";
  const sectionCol = audience === "client" ? "clientSections" : "teamSections";
  const set: Partial<typeof shootOnePage.$inferInsert> = { updatedAt: new Date() };
  if (input.sections) {
    if (input.sections.some((s) => !isSection(s))) throw new DomainError("invalid", "That isn't a section of the One Page.");
    set[sectionCol] = clean(input.sections, audience);
  }
  if (input.on === false) set[tokenCol] = null;
  if ((input.on === true && !r[tokenCol]) || (input.regenerate && r[tokenCol])) set[tokenCol] = newToken();
  ctx.db.update(shootOnePage).set(set).where(eq(shootOnePage.shootId, shootId)).run();
  return getSettings(ctx, shootId);
}

// ---- what a visitor sees ----

export function publicView(ctx: ServiceContext, token: string) {
  if (!token || token.length > 80) throw notFound("This page");
  const r = ctx.db.select().from(shootOnePage).where(eq(shootOnePage.clientToken, token)).get() ?? ctx.db.select().from(shootOnePage).where(eq(shootOnePage.teamToken, token)).get();
  if (!r) throw new DomainError("not_found", "This page isn't available.", 404);
  const audience: Audience = r.clientToken === token ? "client" : "team";
  const show = new Set(clean(audience === "client" ? r.clientSections : r.teamSections, audience));
  const s = shootRow(ctx, r.shootId);
  if (s.status === "cancelled") throw new DomainError("not_found", "This page isn't available.", 404);
  const type = ctx.db.select({ name: tables.shootType.name }).from(tables.shootType).where(eq(tables.shootType.id, s.shootTypeId)).get();
  const events = ctx.db.select().from(shootEvent).where(eq(shootEvent.shootId, s.id)).orderBy(asc(shootEvent.startsAt)).all();
  const withLinks = audience === "client";

  const out: Record<string, unknown> = {
    audience,
    studioName: ctx.settings.get("studio.name") ?? "",
    timezone: ctx.settings.get("studio.timezone") ?? "UTC",
    logo: ctx.settings.get("studio.logoVersion") ? `/api/branding/logo?v=${ctx.settings.get("studio.logoVersion")}` : null,
    shoot: { subject: s.subject, type: type?.name ?? "", status: s.status },
    sections: [...show],
  };
  if (show.has("schedule")) out.schedule = events.map((e) => ({ title: e.title, startsAt: e.startsAt, endsAt: e.endsAt, allDay: e.allDay, location: e.location }));
  else out.schedule = events.slice(0, 1).map((e) => ({ title: "", startsAt: e.startsAt, endsAt: e.endsAt, allDay: e.allDay, location: null }));

  if (show.has("run_sheet")) out.runSheet = listRunSheet(ctx, s.id).map(({ id, shootId: _s, ...rest }) => ({ id, ...rest }));
  if (show.has("contacts")) {
    const primary = ctx.db.select().from(contact).where(eq(contact.id, s.primaryContactId)).get();
    const others = ctx.db
      .select({ role: shootContact.role, c: contact })
      .from(shootContact)
      .innerJoin(contact, eq(contact.id, shootContact.contactId))
      .where(eq(shootContact.shootId, s.id))
      .all();
    const present = (c: typeof contact.$inferSelect, role: string) => ({ name: displayName(c), role, email: c.email ?? null, phone: c.phone ?? null });
    out.contacts = [...(primary ? [present(primary, "Client")] : []), ...others.filter((o) => o.c.id !== s.primaryContactId).map((o) => present(o.c, o.role))];
  }
  const tokenOf = <T extends { id: string }>(rows: Array<{ id: string; token: string }>, item: T) => rows.find((r) => r.id === item.id)?.token;

  if (show.has("orders")) {
    const tokens = ctx.db.select({ id: order.id, token: order.token }).from(order).where(eq(order.shootId, s.id)).all();
    out.orders = listOrders(ctx, { shootId: s.id })
      .filter((o) => o.state !== "draft" && o.state !== "void")
      .map((o) => ({ title: o.title, label: o.label, kind: o.kind, state: o.state, totalCents: o.totalCents, balanceCents: o.balanceCents, link: withLinks && tokenOf(tokens, o) ? linkTo(ctx, `/o/${tokenOf(tokens, o)}`) : null }));
    out.currency = ctx.settings.get("money.currency") ?? "USD";
  }
  if (show.has("contracts")) {
    const rows = ctx.db.select().from(contract).where(eq(contract.shootId, s.id)).orderBy(asc(contract.createdAt)).all();
    out.contracts = rows
      .filter((c) => c.status === "sent" || c.status === "signed")
      .map((c) => ({ title: c.title, state: c.status === "signed" && c.countersignedAt ? "countersigned" : c.status, signedAt: c.signedAt, link: withLinks ? linkTo(ctx, `/c/${c.token}`) : null }));
  }
  if (show.has("questionnaires")) {
    const rows = ctx.db.select().from(questionnaire).where(eq(questionnaire.shootId, s.id)).orderBy(asc(questionnaire.createdAt)).all();
    out.questionnaires = rows.filter((q) => q.status !== "draft").map((q) => ({ title: q.title, status: q.status, submittedAt: q.submittedAt, link: withLinks ? linkTo(ctx, `/q/${q.token}`) : null }));
  }
  if (show.has("galleries")) {
    const rows = ctx.db.select().from(gallery).where(and(eq(gallery.shootId, s.id), eq(gallery.status, "live"))).orderBy(asc(gallery.title)).all();
    out.galleries = rows.map((g) => ({ title: g.title, link: withLinks ? linkTo(ctx, `/g/${g.slug}`) : null }));
  }
  if (show.has("notes")) out.notes = s.notes ? safeRich(s.notes) : null;
  return out;
}
