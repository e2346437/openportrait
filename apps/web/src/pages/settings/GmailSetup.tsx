import { useEffect, useState, type FormEvent } from "react";
import { Button, Callout, CopyValue, Field, Panel, Spinner, StatusChip, TextInput, useToast } from "@openportrait/ui";
import { api } from "../../lib/api.js";
import { useSubmit } from "../../lib/useForm.js";
import { useLoad } from "../../lib/useLoad.js";
import { ExternalLink, Step } from "./Internet.js";

interface GmailState {
  connected: boolean;
  email: string;
  needsReconnect: boolean;
  lastError: string;
  clientId: string;
  hasSecret: boolean;
  redirectUri: string;
  hasPublicUrl: boolean;
}

/** Connects a Gmail account for sending. Sending only: OpenPortrait never asks to read the mailbox. */
export function GmailSetup({ returnedError, onChanged }: { returnedError: string | null; onChanged: () => void }) {
  const toast = useToast();
  const { data: g, error, reload } = useLoad<GmailState>("/gmail");
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (g) setClientId(g.clientId);
  }, [g?.clientId]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useSubmit(() => api("/google/client", { method: "PUT", body: { clientId, ...(secret ? { clientSecret: secret } : {}) } }));
  const connect = useSubmit(async () => {
    const { url } = await api<{ url: string }>("/gmail/connect", { method: "POST" });
    window.location.assign(url);
    return true;
  });

  if (error && !g) return <Callout tone="bad" title="Couldn't load Gmail settings">{error}</Callout>;
  if (!g) return <Spinner label="Loading" />;

  const hasClient = !!g.clientId && g.hasSecret;
  const done = [hasClient, hasClient, g.connected && !g.needsReconnect];
  const current = done.findIndex((d) => !d);
  const stateOf = (i: number) => (done[i] ? "done" : i === current ? "current" : "todo") as "done" | "current" | "todo";
  const onSave = async (e: FormEvent) => {
    e.preventDefault();
    if ((await save.submit()) === undefined) return;
    setSecret("");
    setEditing(false);
    reload();
    toast("Saved");
  };
  const disconnect = async () => {
    if (!window.confirm("Disconnect Gmail? Email will stop sending until you connect Gmail again or choose another option.")) return;
    await api("/gmail", { method: "DELETE" });
    toast("Disconnected");
    reload();
    onChanged();
  };

  if (g.connected) {
    return (
      <Panel
        title="Gmail"
        description={`Connected as ${g.email}. Email is sent from this account and appears in its Sent folder.`}
        actions={<StatusChip tone={g.needsReconnect ? "warn" : "ok"}>{g.needsReconnect ? "Reconnect needed" : "Connected"}</StatusChip>}
      >
        {returnedError ? <Callout tone="bad" title="Gmail sign-in didn't finish">{returnedError}</Callout> : null}
        {g.needsReconnect ? (
          <Callout tone="warn" title="Google needs you to sign in again" action={<Button variant="primary" loading={connect.busy} onClick={connect.submit}>Reconnect</Button>}>
            {g.lastError || "The saved sign-in no longer works."}
          </Callout>
        ) : g.lastError ? (
          <Callout tone="bad" title="The last email didn't go out">{g.lastError}</Callout>
        ) : null}
        {connect.error ? <Callout tone="bad">{connect.error}</Callout> : null}
        <p className="muted">OpenPortrait can only send email through this connection. It can't read your inbox.</p>
        <div className="form-actions">
          <Button variant="ghost" className="danger" onClick={disconnect}>Disconnect</Button>
        </div>
      </Panel>
    );
  }

  return (
    <Panel title="Connect Gmail" description="Use your own Google Cloud project, so no one else's servers sit between you and Google. Setup takes about ten minutes, once. If you already set up Google Calendar, you can reuse its project and client: enable the Gmail API, add the gmail.send scope, and add the redirect address below.">
      {returnedError ? <Callout tone="bad" title="Gmail sign-in didn't finish">{returnedError}</Callout> : null}
      <ol className="steps">
        <Step n={1} state={stateOf(0)} title="Create credentials in Google Cloud">
          <ol>
            <li>
              In Google Cloud, create a project (any name) and turn on the <b>Gmail API</b>.
            </li>
            <li>
              Open <b>Google Auth Platform</b>. Under <b>Branding</b>, enter an app name and your email, then add a <b>home page</b>, a <b>privacy policy link</b> and the <b>authorized domain</b>. Any public page you control works. Google won't publish the app without them.
            </li>
            <li>
              Under <b>Audience</b>, choose <b>External</b>. Under <b>Data Access</b>, add the <b>gmail.send</b> scope (send email on your behalf).
            </li>
            <li>
              Back under <b>Audience</b>, click <b>Publish app</b> so it reads <b>In production</b>. For your own use there's no review, and Google shows an "unverified app" notice you can click through. Without this, Google signs you out every 7 days.
            </li>
            <li>
              Under <b>Clients</b>, create a client of type <b>Web application</b>. Add this authorized redirect URI:
              <CopyValue value={g.redirectUri} label="Gmail redirect address" />
            </li>
            <li>Copy the client ID and secret when Google shows them. The secret is shown only once.</li>
          </ol>
          {!g.hasPublicUrl ? <Callout tone="warn">Set up your public address under Internet access first. Google only sends you back to an address you've registered.</Callout> : null}
          <ExternalLink href="https://console.cloud.google.com/projectcreate">Open Google Cloud</ExternalLink>
          <a href="https://github.com/e2346437/openportrait/blob/main/docs/gmail.md" target="_blank" rel="noreferrer noopener">Step-by-step guide with screenshots</a>
        </Step>
        <Step n={2} state={stateOf(1)} title="Paste the client ID and secret">
          {!hasClient || editing ? (
            <form onSubmit={onSave} noValidate className="form-grid">
              {save.error ? <div className="span-2"><Callout tone="bad">{save.error}</Callout></div> : null}
              <Field className="span-2" label="Client ID" error={save.fieldErrors.clientId}>
                {(p) => <TextInput {...p} autoComplete="off" spellCheck={false} value={clientId} placeholder="123456789-abc.apps.googleusercontent.com" onChange={(e) => setClientId(e.target.value)} />}
              </Field>
              <Field className="span-2" label="Client secret" hint={g.hasSecret ? "Leave blank to keep the saved secret." : undefined}>
                {(p) => <TextInput {...p} type="password" autoComplete="new-password" value={secret} placeholder={g.hasSecret ? "Saved" : "GOCSPX-…"} onChange={(e) => setSecret(e.target.value)} />}
              </Field>
              <div className="span-2 form-actions">
                <Button variant="primary" type="submit" loading={save.busy}>Save</Button>
                {editing ? <Button variant="ghost" onClick={() => setEditing(false)}>Cancel</Button> : null}
              </div>
            </form>
          ) : (
            <p className="muted">
              Saved ({g.clientId.slice(0, 12)}…). <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Change</Button>
            </p>
          )}
        </Step>
        <Step n={3} state={stateOf(2)} title="Sign in with Google">
          <p>OpenPortrait asks for one permission: <b>send email on your behalf</b>. It can't read, search or delete anything in your mailbox.</p>
          {connect.error ? <Callout tone="bad">{connect.error}</Callout> : null}
          <Button variant="primary" icon="mail" disabled={!hasClient || !g.hasPublicUrl} loading={connect.busy} onClick={connect.submit}>
            Connect Gmail
          </Button>
        </Step>
      </ol>
    </Panel>
  );
}
