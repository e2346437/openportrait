/**
 * Sending studio email through the studio's own Gmail account. Uses the same Google OAuth client as the
 * calendar but its own sign-in, and asks for one narrow scope: sending. OpenPortrait cannot read the mailbox.
 */
import nodemailer from "nodemailer";
import { authUrl, exchangeCode, GoogleApiError, GoogleAuthError, tokenRequest, type OAuthClient } from "./api.js";
import type { MailSender } from "../extensions.js";
import type { Settings } from "../settings.js";

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.send";

type Fetch = typeof fetch;
type Mail = Parameters<MailSender["send"]>[0];

export const gmailAuthUrl = (client: OAuthClient, redirectUri: string, state: string) => authUrl(client, redirectUri, state, GMAIL_SCOPE);
export const gmailExchange = exchangeCode;

/** Builds the raw RFC 822 message Gmail's send call expects. */
export async function buildRaw(from: { name: string; address: string }, mail: Mail): Promise<string> {
  const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
  const info = await t.sendMail({
    from: { name: from.name, address: from.address },
    to: mail.toName ? { name: mail.toName, address: mail.to } : mail.to,
    replyTo: mail.replyTo || undefined,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
  });
  return (info.message as Buffer).toString("base64url");
}

/** An error shaped like the SMTP ones, so email delivery knows whether a retry could double-send. */
function sendError(status: number, message: string): Error {
  const e = new Error(message) as Error & { code?: string; responseCode?: number };
  if (status === 401 || status === 403) e.code = "EAUTH";
  else if (status === 429) e.responseCode = 450; // rate limited: refused, safe to retry later
  else if (status >= 400 && status < 500) e.responseCode = 550; // refused outright
  // Anything else (5xx) leaves it unknown, so it is marked unconfirmed rather than sent twice.
  return e;
}

export async function sendViaGmail(client: OAuthClient, refreshToken: string, from: { name: string; address: string }, mail: Mail, f: Fetch = fetch): Promise<void> {
  const t = await tokenRequest({ refresh_token: refreshToken, client_id: client.clientId, client_secret: client.clientSecret, grant_type: "refresh_token" }, f);
  const raw = await buildRaw(from, mail);
  const res = await f("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: { authorization: `Bearer ${t.access_token}`, "content-type": "application/json" },
    body: JSON.stringify({ raw }),
  });
  if (res.ok) return;
  const detail = ((await res.json().catch(() => ({}))) as { error?: { message?: string; status?: string } }).error;
  if (res.status === 403 && /insufficient|scope/i.test(detail?.message ?? "")) throw sendError(401, "Google didn't grant permission to send. Disconnect Gmail and connect it again, and leave the \"send email\" box ticked.");
  if (res.status === 403 && /disabled|not been used|accessNotConfigured/i.test(detail?.message ?? "")) throw sendError(403, "The Gmail API isn't turned on for your Google Cloud project. Enable it, then try again.");
  if (res.status === 401) throw sendError(401, "Google no longer accepts the saved Gmail sign-in. Reconnect Gmail.");
  throw sendError(res.status, detail?.message ? `Gmail refused the message: ${detail.message}` : `Gmail returned ${res.status}.`);
}

/** The Gmail mailbox as a MailSender. Ready while connected and not flagged for reconnect. */
export function gmailSender(settings: () => Settings, f: Fetch = fetch): MailSender {
  return {
    label: "Gmail",
    ready: () => {
      const s = settings();
      return !!s.get("gmail.refreshToken") && !!s.get("gmail.email") && !s.get("gmail.needsReconnect") && !!s.get("google.clientId") && !!s.get("google.clientSecret");
    },
    async send(mail) {
      const s = settings();
      const clientId = s.get("google.clientId");
      const clientSecret = s.get("google.clientSecret");
      const refresh = s.get("gmail.refreshToken");
      const address = s.get("gmail.email");
      if (!clientId || !clientSecret || !refresh || !address) throw sendError(401, "Gmail isn't connected.");
      try {
        await sendViaGmail({ clientId, clientSecret }, refresh, { name: mail.fromName, address }, mail, f);
      } catch (err) {
        if (err instanceof GoogleAuthError) {
          s.set("gmail.needsReconnect", true);
          throw sendError(401, err.message);
        }
        if ((err as { code?: string }).code === "EAUTH") s.set("gmail.needsReconnect", true);
        if (err instanceof GoogleApiError) throw sendError(err.status >= 500 ? 500 : err.status, err.message);
        s.set("gmail.lastError", err instanceof Error ? err.message : String(err));
        throw err;
      }
      s.delete("gmail.lastError");
    },
  };
}
