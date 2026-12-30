import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { Button, Callout, copyText, Dialog, Field, Icon, Spinner, TextInput, useToast } from "@openportrait/ui";
import { SheetDocument, type SheetData } from "../../components/SheetDocument.js";
import { api } from "../../lib/api.js";
import { useSubmit } from "../../lib/useForm.js";
import { useLoad } from "../../lib/useLoad.js";

interface Share {
  id: string;
  includeNotes: boolean;
  url: string;
}

/** The run sheet and shot list on one page: print it, email it, or share a private link. Navigation is hidden when printing. */
export function RunSheetPrintPage() {
  const { id = "" } = useParams();
  const [notes, setNotes] = useState(false);
  const sheet = useLoad<SheetData>(`/shoots/${id}/sheet?notes=${notes ? 1 : 0}`);
  const [dialog, setDialog] = useState<"share" | "email" | null>(null);
  const s = sheet.data;
  return (
    <div className="run-sheet">
      <div className="run-bar no-print">
        <Link to={`/studio/shoots/${id}`} className="back">
          <Icon name="arrowLeft" /> Back to the shoot
        </Link>
        <div className="actions">
          <label className="check">
            <input type="checkbox" checked={notes} onChange={(e) => setNotes(e.target.checked)} />
            <span>Include notes</span>
          </label>
          <Button icon="link" disabled={!s} onClick={() => setDialog("share")}>
            Share
          </Button>
          <Button icon="mail" disabled={!s} onClick={() => setDialog("email")}>
            Email
          </Button>
          <Button variant="primary" icon="note" onClick={() => window.print()} disabled={!s}>
            Print
          </Button>
        </div>
      </div>
      {sheet.error ? <Callout tone="bad" title="Couldn't open the run sheet">{sheet.error}</Callout> : null}
      {!s ? !sheet.error ? <Spinner label="Loading the run sheet" /> : null : <SheetDocument sheet={s} photoSrc={(pid) => `/api/studio/shoots/${id}/shot-list-photos/${pid}`} />}
      <ShareDialog open={dialog === "share"} shootId={id} includeNotes={notes} onClose={() => setDialog(null)} />
      <EmailDialog open={dialog === "email"} shootId={id} includeNotes={notes} onClose={() => setDialog(null)} />
    </div>
  );
}

function ShareDialog({ open, shootId, includeNotes, onClose }: { open: boolean; shootId: string; includeNotes: boolean; onClose: () => void }) {
  const toast = useToast();
  const [shares, setShares] = useState<Share[] | null>(null);
  const load = useSubmit(async () => setShares((await api<{ shares: Share[] }>(`/shoots/${shootId}/sheet/shares`)).shares));
  useEffect(() => {
    if (open) void load.submit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const make = useSubmit(async () => {
    await api(`/shoots/${shootId}/sheet/shares`, { body: { includeNotes } });
    await load.submit();
  });
  const off = async (sh: Share) => {
    try {
      await api(`/shoots/${shootId}/sheet/shares/${sh.id}`, { method: "DELETE" });
      toast("Link turned off");
      await load.submit();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Couldn't turn that off.", "bad");
    }
  };
  const live = (shares ?? []).filter((x) => x.includeNotes === includeNotes);
  const others = (shares ?? []).filter((x) => x.includeNotes !== includeNotes);
  const row = (raw: Share) => {
    // A link made without a public web address saved is a bare path; show it with the address this page was opened from.
    const sh = { ...raw, url: raw.url.startsWith("/") ? `${window.location.origin}${raw.url}` : raw.url };
    return (
    <li key={sh.id} className="share-row">
      <div className="share-url">
        <span>{sh.includeNotes ? "Includes notes and phone number" : "No notes or phone number"}</span>
        <input readOnly className="input" value={sh.url} aria-label="Link" onFocus={(e) => e.currentTarget.select()} />
      </div>
      <Button size="sm" icon="copy" onClick={async () => toast((await copyText(sh.url)) ? "Link copied" : "Select the link and copy it", "ok")}>
        Copy
      </Button>
      <Button size="sm" variant="ghost" className="danger" onClick={() => void off(sh)}>
        Turn off
      </Button>
    </li>
    );
  };
  return (
    <Dialog open={open} onClose={onClose} title="Share a private link" description="Anyone with the link can read this sheet, with its example photos, until you turn the link off. They can't change anything." footer={<Button variant="ghost" onClick={onClose}>Done</Button>}>
      {load.error || make.error ? <Callout tone="bad">{load.error ?? make.error}</Callout> : null}
      {shares === null ? <Spinner label="Loading" /> : (
        <>
          {live.length ? <ul className="share-list">{live.map(row)}</ul> : (
            <Button variant="primary" icon="link" loading={make.busy} onClick={() => void make.submit()}>
              Make a link {includeNotes ? "with notes" : "without notes"}
            </Button>
          )}
          {others.length ? (
            <>
              <p className="hint">Other links for this shoot</p>
              <ul className="share-list">{others.map(row)}</ul>
            </>
          ) : null}
          <p className="hint">The "Include notes" box above decides which link you are making. Leave it off for clients; turn it on for a second shooter.</p>
        </>
      )}
    </Dialog>
  );
}

function EmailDialog({ open, shootId, includeNotes, onClose }: { open: boolean; shootId: string; includeNotes: boolean; onClose: () => void }) {
  const toast = useToast();
  const [to, setTo] = useState("");
  const [message, setMessage] = useState("");
  const { busy, error, submit } = useSubmit(() =>
    api<{ queued: number }>(`/shoots/${shootId}/sheet/email`, { body: { to: to.split(/[\s,;]+/).filter(Boolean), message, includeNotes } }),
  );
  const go = async (e: FormEvent) => {
    e.preventDefault();
    const r = await submit();
    if (r) {
      toast(r.queued === 1 ? "Email on its way" : `${r.queued} emails on their way`);
      setTo("");
      setMessage("");
      onClose();
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Email the run sheet"
      description={includeNotes ? "The link in this email includes your notes and the client's phone number." : "The link in this email has no notes or phone numbers."}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="sheet-email" icon="send" loading={busy} disabled={!to.trim()}>
            Send
          </Button>
        </>
      }
    >
      <form id="sheet-email" onSubmit={go} noValidate className="form-grid">
        {error ? (
          <div className="span-2">
            <Callout tone="bad">{error}</Callout>
          </div>
        ) : null}
        <Field className="span-2" label="To" hint="One or more addresses, separated by commas or spaces.">
          {(p) => <TextInput {...p} type="email" multiple autoComplete="off" value={to} onChange={(e) => setTo(e.target.value)} />}
        </Field>
        <Field className="span-2" label="Message" hint="Optional. It goes above the timeline.">
          {(p) => <textarea {...p} className="input" value={message} maxLength={2000} onChange={(e) => setMessage(e.target.value)} />}
        </Field>
      </form>
    </Dialog>
  );
}
