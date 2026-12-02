import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "@openportrait/config";
import { buildApp } from "../src/app.js";
import { emailConfigured, resolveMailbox, sendTestEmail, setTransportFactory } from "../src/domain/email.js";
import { mailSenders } from "../src/extension-hooks.js";
import { gmailSender, sendViaGmail } from "../src/google/gmail.js";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const mail = { fromName: "Studio", to: "client@example.com", subject: "Hello", text: "Hi" };
const client = { clientId: "id", clientSecret: "secret" };

let app: FastifyInstance;
let root: string;
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "op-gmail-"));
  const config = loadConfig({ OPENPORTRAIT_DATA_ROOT: root, WEB_DIR: path.join(root, "web") });
  fs.mkdirSync(config.galleriesDir, { recursive: true });
  app = await buildApp({ config, startBackground: false, setupCode: null, logger: false });
});
afterEach(async () => {
  setTransportFactory(null);
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("sending through Gmail", () => {
  it("refreshes a token, then posts one base64url message to the send endpoint", async () => {
    const calls: Array<{ url: string; body: string; auth?: string }> = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body), auth: (init.headers as Record<string, string> | undefined)?.authorization });
      return url.includes("oauth2") ? json({ access_token: "tok", expires_in: 3600 }) : json({ id: "m1" });
    }) as unknown as typeof fetch;
    await sendViaGmail(client, "refresh", { name: "Studio", address: "me@gmail.com" }, mail, f);
    expect(calls[1]!.url).toBe("https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
    expect(calls[1]!.auth).toBe("Bearer tok");
    const raw = Buffer.from((JSON.parse(calls[1]!.body) as { raw: string }).raw, "base64url").toString();
    expect(raw).toContain("To: client@example.com");
    expect(raw).toContain("Subject: Hello");
  });

  it("marks a refused send as not delivered and an auth failure as needing reconnect", async () => {
    const s = app.ctx.settings;
    s.set("google.clientId", "id");
    s.set("google.clientSecret", "secret");
    s.set("gmail.refreshToken", "r");
    s.set("gmail.email", "me@gmail.com");
    const f = (async (url: string) => (url.includes("oauth2") ? json({ access_token: "t" }) : json({ error: { message: "Invalid To header" } }, 400))) as unknown as typeof fetch;
    await expect(gmailSender(() => s, f).send(mail)).rejects.toMatchObject({ responseCode: 550 });
    const f2 = (async () => json({ error: "invalid_grant" }, 400)) as unknown as typeof fetch;
    await expect(gmailSender(() => s, f2).send(mail)).rejects.toMatchObject({ code: "EAUTH" });
    expect(s.get("gmail.needsReconnect")).toBe(true);
    expect(gmailSender(() => s).ready()).toBe(false);
  });
});

describe("choosing the mailbox", () => {
  const ready = (label: string) => ({ label, ready: () => true, send: async () => {} });
  it("honours the choice and never falls back to another account", async () => {
    const s = app.ctx.settings;
    s.set("email.host", "smtp.example.com");
    s.set("email.fromAddress", "hello@example.com");
    const ms = ready("Microsoft 365");
    mailSenders.push(ms);
    try {
      s.set("email.provider", "smtp");
      expect(resolveMailbox(s).outside).toBeNull();
      expect(resolveMailbox(s).smtp).not.toBeNull();
      s.set("email.provider", "Microsoft 365");
      expect(resolveMailbox(s).outside?.label).toBe("Microsoft 365");
      // Gmail chosen but not connected: nothing is sent, SMTP and Microsoft stay unused.
      s.set("email.provider", "Gmail");
      expect(resolveMailbox(s)).toMatchObject({ outside: null, smtp: null });
      expect(emailConfigured(s)).toBe(false);
      const t = await sendTestEmail({ db: app.ctx.db, settings: s, config: app.ctx.config, actorId: null }, "a@example.com").catch((e: Error) => e);
      expect(t).toBeInstanceOf(Error);
    } finally {
      mailSenders.splice(mailSenders.indexOf(ms), 1);
    }
  });

  it("sends a test email to the chosen address and records it in the email log", async () => {
    const { recentEmails } = await import("../src/domain/email.js");
    const ctx = { db: app.ctx.db, settings: app.ctx.settings, config: app.ctx.config, actorId: null };
    const sent: string[] = [];
    const ms = { label: "Fake", ready: () => true, send: async (m: { to: string }) => void sent.push(m.to) };
    mailSenders.push(ms as never);
    try {
      app.ctx.settings.set("email.provider", "Fake");
      expect(await sendTestEmail(ctx, "friend@example.com")).toEqual({ ok: true });
      expect(sent).toEqual(["friend@example.com"]);
      expect(recentEmails(ctx, 5)).toMatchObject([{ toAddress: "friend@example.com", kind: "test", status: "sent" }]);
      ms.send = async () => { throw Object.assign(new Error("no"), { code: "EAUTH" }); };
      expect(await sendTestEmail(ctx, "friend@example.com")).toMatchObject({ ok: false });
      expect(recentEmails(ctx, 5)[0]).toMatchObject({ kind: "test", status: "failed" });
    } finally {
      mailSenders.splice(mailSenders.indexOf(ms as never), 1);
    }
  });

  it("rejects choosing a mailbox that doesn't exist", async () => {
    const { saveMailboxChoice } = await import("../src/domain/email.js");
    expect(() => saveMailboxChoice({ db: app.ctx.db, settings: app.ctx.settings, config: app.ctx.config, actorId: null }, "Nope")).toThrow();
  });
});
