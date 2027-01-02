import crypto from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { tables } from "@openportrait/db";
import { DomainError, linkTo, notFound, type ServiceContext } from "./context.js";
import { composeEmail, emailConfigured, queueEmail } from "./email.js";
import { listRunSheet } from "./runsheet.js";
import { getShoot } from "./shoots.js";
import { listShotList, type ShotNodeView } from "./shotlist.js";

const { shootShare, shoot, shotNode } = tables;

export interface SheetView {
  studioName: string;
  subject: string;
  shootType: string;
  includeNotes: boolean;
  client: { name: string; phone: string | null };
  events: Array<{ title: string; startsAt: number; endsAt: number; allDay: boolean; location: string | null }>;
  contacts: Array<{ role: string; name: string }>;
  timeline: Array<{ id: string; startMinutes: number; durationMinutes: number | null; title: string; location: string | null; notes: string | null }>;
  nodes: ShotNodeView[];
  timezone: string;
}

/**
 * The run sheet and shot list as one document. With `includeNotes` off, every note and the client's phone number
 * are removed here, on the server, so a link or email built from it cannot carry them.
 */
export function buildSheet(ctx: ServiceContext, shootId: string, includeNotes: boolean): SheetView {
  const s = getShoot(ctx, shootId);
  return {
    studioName: ctx.settings.get("studio.name") ?? "",
    subject: s.subject,
    shootType: s.shootType.name,
    includeNotes,
    client: { name: s.primary.name, phone: includeNotes ? s.primary.phone : null },
    events: s.events.map((e) => ({ title: e.title, startsAt: +e.startsAt, endsAt: +e.endsAt, allDay: e.allDay, location: e.location })),
    contacts: s.contacts.map((c) => ({ role: c.role, name: c.name })),
    timeline: listRunSheet(ctx, shootId).map((t) => ({ id: t.id, startMinutes: t.startMinutes, durationMinutes: t.durationMinutes, title: t.title, location: t.location, notes: includeNotes ? t.notes : null })),
    nodes: listShotList(ctx, shootId).map((n) => ({ ...n, note: includeNotes ? n.note : null, contactId: null })),
    timezone: ctx.settings.get("studio.timezone") ?? "UTC",
  };
}

const newToken = () => crypto.randomBytes(24).toString("base64url");

function shootExists(ctx: ServiceContext, shootId: string) {
  if (!ctx.db.select({ id: shoot.id }).from(shoot).where(eq(shoot.id, shootId)).get()) throw notFound("Shoot");
}

function shareView(ctx: ServiceContext, r: typeof shootShare.$inferSelect) {
  return { id: r.id, includeNotes: r.includeNotes, createdAt: +r.createdAt, url: linkTo(ctx, `/sheet/${r.token}`) };
}

export function listShares(ctx: ServiceContext, shootId: string) {
  shootExists(ctx, shootId);
  return ctx.db.select().from(shootShare).where(and(eq(shootShare.shootId, shootId), isNull(shootShare.revokedAt))).orderBy(desc(shootShare.createdAt)).all().map((r) => shareView(ctx, r));
}

/** The live link for this shoot with this notes setting, made if there isn't one yet. */
export function ensureShare(ctx: ServiceContext, shootId: string, includeNotes: boolean) {
  shootExists(ctx, shootId);
  const have = ctx.db.select().from(shootShare).where(and(eq(shootShare.shootId, shootId), eq(shootShare.includeNotes, includeNotes), isNull(shootShare.revokedAt))).get();
  if (have) return shareView(ctx, have);
  const id = crypto.randomUUID();
  ctx.db.insert(shootShare).values({ id, shootId, token: newToken(), includeNotes }).run();
  return shareView(ctx, ctx.db.select().from(shootShare).where(eq(shootShare.id, id)).get()!);
}

export function revokeShare(ctx: ServiceContext, shootId: string, shareId: string) {
  const r = ctx.db.select().from(shootShare).where(eq(shootShare.id, shareId)).get();
  if (!r || r.shootId !== shootId) throw notFound("That link");
  ctx.db.update(shootShare).set({ revokedAt: new Date() }).where(eq(shootShare.id, shareId)).run();
  return { ok: true };
}

/** A live (not turned off) share by its token, or a not-found error that says nothing about why. */
export function shareByToken(ctx: ServiceContext, token: string) {
  const r = ctx.db.select().from(shootShare).where(eq(shootShare.token, token)).get();
  if (!r || r.revokedAt) throw notFound("This page");
  return r;
}

export function publicSheet(ctx: ServiceContext, token: string) {
  const r = shareByToken(ctx, token);
  return buildSheet(ctx, r.shootId, r.includeNotes);
}

/** An example photo, only if a live link's shoot owns it and the photo is on that sheet. */
export function publicPhoto(ctx: ServiceContext, token: string, photoId: string) {
  const r = shareByToken(ctx, token);
  const used = ctx.db.select({ id: shotNode.id }).from(shotNode).where(and(eq(shotNode.shootId, r.shootId), eq(shotNode.photoId, photoId))).get();
  if (!used) throw notFound("Photo");
  const row = ctx.db.select().from(tables.shotPhoto).where(eq(tables.shotPhoto.id, photoId)).get();
  if (!row) throw notFound("Photo");
  return row;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface SheetEmailInput {
  to: string[];
  message?: string;
  includeNotes: boolean;
}

const clock = (m: number) => `${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, "0")} ${m < 720 ? "AM" : "PM"}`;

/** Email the sheet's link, with the timeline written out in the message so it reads without opening anything. */
export function emailSheet(ctx: ServiceContext, shootId: string, input: SheetEmailInput) {
  if (!emailConfigured(ctx.settings)) throw new DomainError("email_not_set_up", "Email isn't set up yet. Add a mailbox in Settings, then try again.", 409);
  const to = [...new Set(input.to.map((a) => a.trim().toLowerCase()).filter(Boolean))];
  if (!to.length) throw new DomainError("invalid", "Add at least one email address.");
  if (to.length > 10) throw new DomainError("invalid", "Send to up to 10 people at a time.");
  const bad = to.find((a) => !EMAIL.test(a));
  if (bad) throw new DomainError("invalid", `"${bad}" doesn't look like an email address.`);
  if (!/^https?:\/\//.test(linkTo(ctx, "/"))) throw new DomainError("no_url", "Set your studio's public web address in Settings first, so the link in the email works for the people you send it to.", 409);
  const share = ensureShare(ctx, shootId, input.includeNotes);
  const sheet = buildSheet(ctx, shootId, input.includeNotes);
  const studio = sheet.studioName || "Your photographer";
  const lines = sheet.timeline.map((t) => `${clock(t.startMinutes)}  ${t.title}${t.location ? ` (${t.location})` : ""}`);
  const paragraphs = [`Here is the plan for ${sheet.subject}.`, ...(input.message?.trim() ? [input.message.trim().slice(0, 2000)] : []), ...(lines.length ? [lines.join("\n")] : []), "The full sheet, with the shot list and example photos, is at the link below."];
  const mail = composeEmail(studio, paragraphs, { label: "Open the run sheet", url: share.url });
  let sent = 0;
  for (const addr of to) if (queueEmail(ctx, { to: addr, subject: `Run sheet: ${sheet.subject}`, text: mail.text, html: mail.html, kind: "shoot.sheet", shootId })) sent++;
  if (!sent) throw new DomainError("email_failed", "No email was queued. Check the addresses and the mailbox settings.", 409);
  return { queued: sent, share };
}
