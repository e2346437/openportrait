import crypto from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import nodemailer, { type Transporter } from "nodemailer";
import { tables, type Db } from "@openportrait/db";
import { defineJob, enqueue } from "@openportrait/jobs";
import type { Settings } from "../settings.js";
import { DomainError, type ServiceContext } from "./context.js";
import { mailSenders } from "../extension-hooks.js";
import type { MailSender } from "../extensions.js";

const { emailLog } = tables;

export interface EmailConfig {
  host: string;
  port: number;
  security: "none" | "starttls" | "tls";
  user: string;
  password: string;
  fromName: string;
  fromAddress: string;
  replyTo: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The saved SMTP settings, or null until a server and sender address are set. */
export function getEmailConfig(settings: Settings): EmailConfig | null {
  const host = settings.get("email.host");
  const fromAddress = settings.get("email.fromAddress");
  if (!host || !fromAddress) return null;
  return {
    host,
    port: settings.get("email.port") ?? 587,
    security: settings.get("email.security") ?? "starttls",
    user: settings.get("email.user") ?? "",
    password: settings.get("email.password") ?? "",
    fromName: settings.get("email.fromName") || settings.get("studio.name") || "",
    fromAddress,
    replyTo: settings.get("email.replyTo") ?? "",
  };
}

/** What the settings screen shows: everything except the password. */
export function emailSettingsView(settings: Settings) {
  const c = getEmailConfig(settings);
  return {
    configured: emailConfigured(settings),
    outside: resolveMailbox(settings).outside?.label ?? null,
    provider: settings.get("email.provider") ?? null,
    mailboxes: mailboxChoices(settings),
    gmail: {
      connected: !!settings.get("gmail.refreshToken"),
      email: settings.get("gmail.email") ?? "",
      needsReconnect: !!settings.get("gmail.needsReconnect"),
      lastError: settings.get("gmail.lastError") ?? "",
      hasClient: !!settings.get("google.clientId") && !!settings.get("google.clientSecret"),
    },
    host: settings.get("email.host") ?? "",
    port: settings.get("email.port") ?? 587,
    security: settings.get("email.security") ?? "starttls",
    user: settings.get("email.user") ?? "",
    hasPassword: !!settings.get("email.password"),
    fromName: settings.get("email.fromName") ?? "",
    fromAddress: settings.get("email.fromAddress") ?? "",
    replyTo: settings.get("email.replyTo") ?? "",
  };
}

export interface EmailSettingsInput {
  host: string;
  port: number;
  security: "none" | "starttls" | "tls";
  user?: string;
  /** Omitted or blank keeps the saved password. */
  password?: string;
  fromName?: string;
  fromAddress: string;
  replyTo?: string;
}

export function saveEmailSettings(ctx: ServiceContext, input: EmailSettingsInput) {
  const host = input.host.trim();
  if (!host) throw new DomainError("invalid", "Enter your email provider's server name, such as smtp.example.com.");
  if (!EMAIL.test(input.fromAddress.trim())) throw new DomainError("invalid", "Enter the address emails should come from.");
  if (input.replyTo?.trim() && !EMAIL.test(input.replyTo.trim())) throw new DomainError("invalid", "The reply-to address isn't valid.");
  const s = ctx.settings;
  s.set("email.host", host);
  s.set("email.port", input.port);
  s.set("email.security", input.security);
  s.set("email.user", input.user?.trim() ?? "");
  if (input.password) s.set("email.password", input.password);
  s.set("email.fromName", input.fromName?.trim() ?? "");
  s.set("email.fromAddress", input.fromAddress.trim());
  s.set("email.replyTo", input.replyTo?.trim() ?? "");
}

/**
 * Which mailbox sends the studio's email. The owner's choice ("smtp", or a mailbox's name such as "Gmail")
 * is honoured exactly: if the chosen mailbox isn't ready, nothing is sent, rather than quietly using another
 * account. With no choice saved, the first connected mailbox wins, else SMTP (how it worked before the choice existed).
 */
export function resolveMailbox(settings: Settings): { outside: MailSender | null; smtp: EmailConfig | null; config: EmailConfig | null } {
  const config = getEmailConfig(settings);
  const choice = settings.get("email.provider");
  const ready = mailSenders.filter((m) => m.ready());
  if (choice === "smtp") return { outside: null, smtp: config, config };
  if (choice) return { outside: ready.find((m) => m.label === choice) ?? null, smtp: null, config };
  const outside = ready[0] ?? null;
  return { outside, smtp: outside ? null : config, config };
}

/** Every way email could be sent, and whether each is ready, for the settings screen. */
export function mailboxChoices(settings: Settings): Array<{ id: string; label: string; ready: boolean }> {
  return [...mailSenders.map((m) => ({ id: m.label, label: m.label, ready: m.ready() })), { id: "smtp", label: "SMTP server", ready: !!getEmailConfig(settings) }];
}

export function saveMailboxChoice(ctx: ServiceContext, id: string) {
  if (!mailboxChoices(ctx.settings).some((c) => c.id === id)) throw new DomainError("invalid", "That email option isn't available.");
  ctx.settings.set("email.provider", id);
}

/** True when email can go out through the chosen mailbox. */
export function emailConfigured(settings: Settings): boolean {
  const r = resolveMailbox(settings);
  return !!r.outside || !!r.smtp;
}

// ---- sending ----

export type TransportFactory = (config: EmailConfig) => Pick<Transporter, "sendMail">;

const smtp: TransportFactory = (c) =>
  nodemailer.createTransport({
    host: c.host,
    port: c.port,
    secure: c.security === "tls",
    requireTLS: c.security === "starttls",
    ignoreTLS: c.security === "none",
    auth: c.user ? { user: c.user, pass: c.password } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });

let factory: TransportFactory = smtp;
/** Tests swap in a fake mailbox. */
export function setTransportFactory(f: TransportFactory | null): void {
  factory = f ?? smtp;
}

/** Turns what SMTP servers say into something a photographer can act on. */
export function friendlyEmailError(err: unknown): string {
  const e = err as { code?: string; responseCode?: number; message?: string };
  if (e.code === "EAUTH" || e.responseCode === 535) return "The email server refused the username or password. For Gmail and similar, use an app password, not your normal one.";
  if (e.code === "ECONNREFUSED") return "Couldn't connect to the email server. Check the server name and port.";
  if (e.code === "ENOTFOUND" || e.code === "EAI_AGAIN") return "The email server name wasn't found. Check it for typos.";
  if (e.code === "ETIMEDOUT" || e.code === "ESOCKET" || e.code === "ECONNECTION") return "The email server didn't answer. Check the port and the security setting, and that this server can make outgoing connections.";
  if (e.responseCode === 550 || e.responseCode === 553) return "The email server rejected the sender or recipient address. The From address often has to belong to your email account.";
  return e.message || "The email couldn't be sent.";
}

export interface OutgoingEmail {
  to: string;
  toName?: string | null;
  subject: string;
  text: string;
  html?: string;
  kind?: string;
  contactId?: string | null;
  shootId?: string | null;
  galleryId?: string | null;
}

/**
 * Queues an email and records it. Returns null when email isn't set up, so callers that send as a
 * courtesy (a thank-you after an inquiry) can carry on without it.
 */
export function queueEmail(ctx: { db: Db; settings: Settings }, mail: OutgoingEmail): string | null {
  if (!emailConfigured(ctx.settings)) return null;
  if (!EMAIL.test(mail.to)) return null;
  const id = crypto.randomUUID();
  // The log row and its job are saved together, so a crash can't leave a row nothing will ever send.
  ctx.db.transaction((tx) => {
    tx.insert(emailLog).values({ id, toAddress: mail.to, toName: mail.toName ?? null, subject: mail.subject, bodyText: mail.text, bodyHtml: mail.html ?? null, kind: mail.kind ?? "other", contactId: mail.contactId ?? null, shootId: mail.shootId ?? null, galleryId: mail.galleryId ?? null }).run();
    enqueue(tx as unknown as Db, "email.send", { id });
  });
  return id;
}

/** Stable per email, so if a server ever did receive it twice, mail systems can see it is the same message. */
function messageIdFor(id: string, fromAddress: string): string {
  const domain = fromAddress.split("@")[1] || "openportrait.local";
  return `<${id}@${domain}>`;
}

/**
 * True when the error proves the message was NOT accepted, so trying again can't double-send: the
 * connection never opened, the login failed, or the server answered with a refusal. Anything else
 * (a timeout or dropped socket mid-conversation) leaves it unknown.
 */
export function notDeliveredForSure(err: unknown): boolean {
  const e = err as { code?: string; command?: string; responseCode?: number };
  if (e.command === "CONN") return true;
  if (e.code === "EAUTH" || e.code === "EENVELOPE" || e.code === "ECONNREFUSED" || e.code === "ENOTFOUND" || e.code === "EAI_AGAIN") return true;
  return typeof e.responseCode === "number" && e.responseCode >= 400;
}

/**
 * At-most-once delivery. The row is claimed (queued -> sending) before the mail server is contacted, so a
 * second run of the same job, after a crash, restart or retry, finds it claimed and never sends again.
 */
async function deliver(db: Db, settings: Settings, id: string): Promise<void> {
  const row = db.select().from(emailLog).where(eq(emailLog.id, id)).get();
  if (!row) return;
  if (row.status === "sending") {
    // The job is running again but the last attempt never reported back, so it died mid-send.
    db.update(emailLog).set({ status: "unconfirmed", error: "OpenPortrait restarted while this was sending, so it may or may not have gone out. Check your email's Sent folder before sending it again." }).where(and(eq(emailLog.id, id), eq(emailLog.status, "sending"))).run();
    return;
  }
  if (row.status !== "queued") return; // sent, failed or unconfirmed: already settled
  const { outside, smtp: config, config: saved } = resolveMailbox(settings);
  if (!config && !outside) {
    db.update(emailLog).set({ status: "failed", error: "The email option you chose isn't connected. Check Settings > Email." }).where(eq(emailLog.id, id)).run();
    return;
  }
  const claimed = db.update(emailLog).set({ status: "sending" }).where(and(eq(emailLog.id, id), eq(emailLog.status, "queued"))).returning({ id: emailLog.id }).get();
  if (!claimed) return; // another run got it first
  try {
    if (outside) {
      await outside.send({ fromName: saved?.fromName || settings.get("studio.name") || "", to: row.toAddress, toName: row.toName, replyTo: saved?.replyTo || undefined, subject: row.subject, text: row.bodyText, html: row.bodyHtml ?? undefined });
    } else if (config) await factory(config).sendMail({
      from: { name: config.fromName, address: config.fromAddress },
      to: row.toName ? { name: row.toName, address: row.toAddress } : row.toAddress,
      replyTo: config.replyTo || undefined,
      messageId: messageIdFor(id, config.fromAddress),
      subject: row.subject,
      text: row.bodyText,
      html: row.bodyHtml ?? undefined,
    });
    db.update(emailLog).set({ status: "sent", sentAt: new Date(), error: null }).where(eq(emailLog.id, id)).run();
  } catch (err) {
    const message = friendlyEmailError(err);
    if (!notDeliveredForSure(err)) {
      // It may have gone out. Don't retry; let the owner check rather than risk a second copy to a client.
      db.update(emailLog).set({ status: "unconfirmed", error: `${message} It may still have been delivered, so check your Sent folder before sending it again.` }).where(eq(emailLog.id, id)).run();
      return;
    }
    // A wrong password or a refused address won't fix itself; connection trouble and temporary (4xx) refusals are worth another try.
    const permanent = (err as { code?: string }).code === "EAUTH" || ((err as { responseCode?: number }).responseCode ?? 0) >= 500;
    db.update(emailLog).set({ status: permanent ? "failed" : "queued", error: message }).where(eq(emailLog.id, id)).run();
    if (!permanent) throw err;
  }
}

export function registerEmailJob(settings: () => Settings) {
  defineJob("email.send", async (p: { id: string }, { db }) => deliver(db, settings(), p.id), { maxAttempts: 4 });
}

/** Sends one now and waits, so the settings screen can show the real error. It is logged like any other email. */
export async function sendTestEmail(ctx: ServiceContext, to: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const { outside, smtp: config, config: saved } = resolveMailbox(ctx.settings);
  if (!config && !outside) throw new DomainError("not_configured", "The email option you chose isn't connected yet. Finish setting it up first.");
  const subject = "Test email from OpenPortrait";
  const text = "This is a test. If you're reading it, OpenPortrait can send email.";
  const id = crypto.randomUUID();
  ctx.db.insert(emailLog).values({ id, toAddress: to, subject, bodyText: text, kind: "test", status: "sending" }).run();
  try {
    if (outside) {
      await outside.send({ fromName: saved?.fromName || ctx.settings.get("studio.name") || "", to, subject, text });
    } else {
      if (!config) throw new Error("Email isn't set up.");
      await factory(config).sendMail({ from: { name: config.fromName, address: config.fromAddress }, to, replyTo: config.replyTo || undefined, messageId: messageIdFor(id, config.fromAddress), subject, text });
    }
    ctx.db.update(emailLog).set({ status: "sent", sentAt: new Date(), error: null }).where(eq(emailLog.id, id)).run();
    return { ok: true };
  } catch (err) {
    const message = friendlyEmailError(err);
    const sure = notDeliveredForSure(err);
    ctx.db.update(emailLog).set({ status: sure ? "failed" : "unconfirmed", error: message }).where(eq(emailLog.id, id)).run();
    return { ok: false, message };
  }
}

export function recentEmails(ctx: ServiceContext, limit = 50) {
  return ctx.db
    .select({ id: emailLog.id, toAddress: emailLog.toAddress, subject: emailLog.subject, kind: emailLog.kind, status: emailLog.status, error: emailLog.error, createdAt: emailLog.createdAt, sentAt: emailLog.sentAt, contactId: emailLog.contactId, shootId: emailLog.shootId, galleryId: emailLog.galleryId })
    .from(emailLog)
    .orderBy(desc(emailLog.createdAt))
    .limit(Math.min(limit, 200))
    .all();
}

// ---- layout ----

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A plain, readable email: the studio's name, some paragraphs, an optional button. Works in dark mode and old clients. */
export function composeEmail(studio: string, paragraphs: string[], action?: { label: string; url: string }): { text: string; html: string } {
  const text = [...paragraphs, ...(action ? [`${action.label}: ${action.url}`] : []), `\n${studio}`].join("\n\n");
  const body = paragraphs.map((p) => `<p style="margin:0 0 16px;line-height:1.55">${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
  const button = action ? `<p style="margin:24px 0"><a href="${esc(action.url)}" style="background:#171613;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:999px;font-weight:600;display:inline-block">${esc(action.label)}</a></p><p style="margin:0 0 16px;font-size:13px;color:#6b655b">Or paste this into your browser:<br>${esc(action.url)}</p>` : "";
  const html = `<!doctype html><html><body style="margin:0;background:#f3eee5;padding:24px"><div style="max-width:560px;margin:0 auto;background:#ffffff;color:#171613;border-radius:14px;padding:32px;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;font-size:16px"><p style="margin:0 0 24px;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:#6b655b">${esc(studio)}</p>${body}${button}</div></body></html>`;
  return { text, html };
}
