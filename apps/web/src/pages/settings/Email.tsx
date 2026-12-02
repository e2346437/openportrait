import { AddOnPrompt } from "../../components/AddOnPrompt.js";
import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router";
import { Button, Callout, EmptyState, Field, Panel, Spinner, StatusChip, TextInput, useToast } from "@openportrait/ui";
import { api } from "../../lib/api.js";
import { relative } from "../../lib/time.js";
import { useSubmit } from "../../lib/useForm.js";
import { useLoad } from "../../lib/useLoad.js";
import { GmailSetup } from "./GmailSetup.js";

interface EmailState {
  configured: boolean;
  /** Set when an extension's mailbox is sending the studio's email. */
  outside?: string | null;
  /** The owner's saved choice, or null when none has been made. */
  provider: string | null;
  mailboxes: Array<{ id: string; label: string; ready: boolean }>;
  host: string;
  port: number;
  security: "none" | "starttls" | "tls";
  user: string;
  hasPassword: boolean;
  fromName: string;
  fromAddress: string;
  replyTo: string;
  recent: Array<{ id: string; toAddress: string; subject: string; kind: string; status: string; error: string | null; createdAt: string | number; sentAt: string | number | null }>;
}

const PRESETS: Array<{ label: string; host: string; port: number; security: "starttls" | "tls" }> = [
  { label: "Gmail / Google Workspace", host: "smtp.gmail.com", port: 587, security: "starttls" },
  { label: "Microsoft 365", host: "smtp.office365.com", port: 587, security: "starttls" },
  { label: "Fastmail", host: "smtp.fastmail.com", port: 465, security: "tls" },
];

/** Where outgoing email (inquiry replies, booking confirmations) is sent from. */
export function EmailSettingsPage() {
  const toast = useToast();
  const { data, error, reload } = useLoad<EmailState>("/email");
  const [params, setParams] = useSearchParams();
  const [shown, setShown] = useState<string | null>(null);
  const gmailError = params.get("gmail_error");
  useEffect(() => {
    if (params.get("gmail") === "connected") {
      toast("Gmail connected.");
      setShown("Gmail");
    }
    if (gmailError) setShown("Gmail");
    if (params.has("gmail")) {
      const p = new URLSearchParams(params);
      p.delete("gmail");
      setParams(p, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [f, setF] = useState({ host: "", port: "587", security: "starttls", user: "", password: "", fromName: "", fromAddress: "", replyTo: "" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  useEffect(() => {
    if (data) setF({ host: data.host, port: String(data.port), security: data.security, user: data.user, password: "", fromName: data.fromName, fromAddress: data.fromAddress, replyTo: data.replyTo });
  }, [data?.host, data?.port, data?.security, data?.user, data?.fromName, data?.fromAddress, data?.replyTo]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useSubmit(() => api("/email", { method: "PUT", body: { ...f, port: Number(f.port), ...(f.password ? { password: f.password } : {}) } }));
  const [testTo, setTestTo] = useState("");
  const test = useSubmit(() => api<{ to: string }>("/email/test", { method: "POST", body: { to: testTo.trim() || undefined } }));

  if (error && !data) return <Callout tone="bad" title="Couldn't load email settings">{error}</Callout>;
  if (!data) return <Spinner label="Loading" />;

  const active = data.provider ?? data.outside ?? "smtp";
  const view = shown ?? active;
  const choose = async (id: string) => {
    setShown(id);
    const box = data.mailboxes.find((m) => m.id === id);
    if (!box?.ready) return; // Set it up first; it becomes the sender once it is ready and chosen.
    try {
      await api("/email/provider", { method: "PUT", body: { provider: id } });
      toast(`Email now sends with ${box.label}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "That didn't save.");
    }
    reload();
  };
  const useThis = async () => {
    await api("/email/provider", { method: "PUT", body: { provider: view } });
    toast("Saved");
    reload();
  };
  const onSave = async (e: FormEvent) => {
    e.preventDefault();
    if ((await save.submit()) === undefined) return;
    toast("Saved");
    reload();
  };
  const onTest = async () => {
    const r = await test.submit();
    if (r) toast(`Test email sent to ${r.to}`);
    reload();
  };

  const smtpShown = view === "smtp";
  const chosenNotReady = !!data.provider && !data.mailboxes.find((m) => m.id === data.provider)?.ready;
  const viewBox = data.mailboxes.find((m) => m.id === view);
  return (
    <div className="stack">
      <Panel title="Send email with" description="Choose which account your booking confirmations and replies go out from." actions={<StatusChip tone={data.configured ? "ok" : "warn"}>{data.configured ? "Ready" : "Not set up"}</StatusChip>}>
        <fieldset className="mailbox-choice">
          <legend className="sr-only">Email account</legend>
          {data.mailboxes.map((m) => (
            <label key={m.id}>
              <input type="radio" name="mailbox" checked={view === m.id} onChange={() => choose(m.id)} />
              <b>{m.label}</b>
              <small>{m.id === "smtp" ? "Any email provider, with an app password." : m.id === "Gmail" ? "Sign in with Google. No app password." : "Sign in with Microsoft."}</small>
              <span>
                <StatusChip tone={m.ready ? "ok" : "warn"}>{m.ready ? "Connected" : "Not connected"}</StatusChip>
              </span>
            </label>
          ))}
        </fieldset>
        {chosenNotReady ? <Callout tone="warn">{data.provider === "smtp" ? "Add your server details below." : `${data.provider} is chosen but isn't connected, so email isn't being sent. Connect it, or pick another option.`}</Callout> : null}
        <Field label="Send a test email to" hint="Leave blank to send it to your own sign-in address.">
          {(p) => <TextInput {...p} type="email" inputMode="email" autoComplete="email" placeholder="you@example.com" value={testTo} onChange={(e) => setTestTo(e.target.value)} />}
        </Field>
        <div className="form-actions">
          {viewBox?.ready && active !== view ? (
            <Button variant="primary" onClick={useThis}>Use {viewBox.label}</Button>
          ) : null}
          <Button type="button" icon="mail" disabled={!data.configured} loading={test.busy} onClick={onTest}>
            Send a test email
          </Button>
        </div>
        {test.error ? (
          <Callout tone="bad" title="The test email didn't go through">
            {test.error}
          </Callout>
        ) : null}
      </Panel>

      {view === "Gmail" ? <GmailSetup returnedError={gmailError} onChanged={reload} /> : null}
      {view !== "Gmail" && view !== "smtp" ? (
        <Callout tone="info">{view} is connected from Settings &gt; Extensions. Once it's connected, come back here and choose it.</Callout>
      ) : null}
      {smtpShown ? (
      <Panel
        title="Outgoing email"
        description="OpenPortrait sends booking confirmations and inquiry replies through your own email account, so they come from you."
        >
        <form onSubmit={onSave} noValidate className="form-grid">
          {save.error ? (
            <div className="span-2">
              <Callout tone="bad">{save.error}</Callout>
            </div>
          ) : null}
          <div className="span-2 presets" role="group" aria-label="Fill in common providers">
            {PRESETS.map((p) => (
              <button key={p.label} type="button" className="btn sm" onClick={() => setF((x) => ({ ...x, host: p.host, port: String(p.port), security: p.security }))}>
                {p.label}
              </button>
            ))}
          </div>
          <Field label="Server" hint="For example smtp.example.com." error={save.fieldErrors.host}>
            {(p) => <TextInput {...p} value={f.host} onChange={set("host")} autoComplete="off" spellCheck={false} />}
          </Field>
          <div className="form-grid tight">
            <Field label="Port">{(p) => <TextInput {...p} inputMode="numeric" value={f.port} onChange={set("port")} />}</Field>
            <Field label="Security">
              {(p) => (
                <select {...p} className="input" value={f.security} onChange={set("security")}>
                  <option value="starttls">STARTTLS (587)</option>
                  <option value="tls">SSL/TLS (465)</option>
                  <option value="none">None</option>
                </select>
              )}
            </Field>
          </div>
          <Field label="Username">{(p) => <TextInput {...p} value={f.user} onChange={set("user")} autoComplete="off" />}</Field>
          <Field label="Password" hint={data.hasPassword ? "Saved. Leave blank to keep it. Many providers need an app password." : "Many providers need an app password."}>
            {(p) => <TextInput {...p} type="password" value={f.password} onChange={set("password")} autoComplete="new-password" placeholder={data.hasPassword ? "••••••••" : ""} />}
          </Field>
          <Field label="From name" hint="Defaults to your studio name.">{(p) => <TextInput {...p} value={f.fromName} onChange={set("fromName")} />}</Field>
          <Field label="From address" error={save.fieldErrors.fromAddress}>{(p) => <TextInput {...p} type="email" value={f.fromAddress} onChange={set("fromAddress")} />}</Field>
          <Field className="span-2" label="Reply-to" hint="Optional. Where client replies should go.">{(p) => <TextInput {...p} type="email" value={f.replyTo} onChange={set("replyTo")} />}</Field>
          <div className="span-2 form-actions">
            <Button variant="primary" type="submit" loading={save.busy}>
              Save
            </Button>
          </div>
        </form>
      </Panel>
      ) : null}

      <Panel title="Recent emails" description="The latest 50 messages OpenPortrait sent, including test emails." flush>
        {data.recent.length === 0 ? (
          <EmptyState icon="mail" title="Nothing sent yet">Booking confirmations and inquiry replies will show up here.</EmptyState>
        ) : (
          <ul className="activity mail-log">
            {data.recent.map((m) => (
              <li key={m.id}>
                <StatusChip tone={m.status === "sent" ? "ok" : m.status === "failed" ? "bad" : "neutral"}>{m.status}</StatusChip>
                <span className="mail-what">
                  <b>{m.subject}{m.kind === "test" ? " (test)" : ""}</b>
                  <small>
                    {m.toAddress}
                    {m.error ? ` · ${m.error}` : ""}
                  </small>
                </span>
                <time>{relative(new Date(m.createdAt).getTime())}</time>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <AddOnPrompt feature="microsoft365" />
    </div>
  );
}
