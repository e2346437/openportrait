import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Button, Callout, Dialog, Field, Panel, StatusChip, Switch, TextArea, TextInput, useToast } from "@openportrait/ui";
import { api } from "../lib/api.js";
import { SHOOT_STATUS, type ShootDetail } from "../lib/types.js";
import { useSubmit } from "../lib/useForm.js";
import { GroupDayBilling } from "./GroupDayBilling.js";

const BILLING = {
  self: "Each person is billed on their own",
  parent: "One invoice to the organisation covers everyone",
} as const;

/** Group days: one shoot for a whole block of people (office headshots, a mini-session day), one child shoot per person or family. */
export function GroupDayPanel({ shoot, onChange }: { shoot: ShootDetail; onChange: (next: ShootDetail) => void | Promise<void> }) {
  const toast = useToast();
  const [pasting, setPasting] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [include, setInclude] = useState(true);
  const [removing, setRemoving] = useState<{ id: string; subject: string } | null>(null);

  const convert = useSubmit(async () => {
    await api(`/shoots/${shoot.id}/group-day`, { method: "POST", body: {} });
    await onChange(await api<ShootDetail>(`/shoots/${shoot.id}`));
    toast("This shoot is now a group day");
  });
  const setBilling = async (billTo: "self" | "parent") => {
    try {
      await onChange(await api<ShootDetail>(`/shoots/${shoot.id}`, { method: "PATCH", body: { billTo } }));
    } catch (err) {
      toast(err instanceof Error ? err.message : "That didn't save.", "bad");
    }
  };
  const add = useSubmit(async () => {
    const r = await api<{ child: { subject: string }; matched: boolean; duplicate: boolean; folderError: string | null }>(`/shoots/${shoot.id}/people`, { method: "POST", body: { name, email, include } });
    setName("");
    setEmail("");
    await onChange(await api<ShootDetail>(`/shoots/${shoot.id}`));
    toast(r.duplicate ? `${r.child.subject} was already on the list` : r.matched ? `${r.child.subject} added, matched to an existing client` : `${r.child.subject} added`);
  });
  const setSubgalleries = async (on: boolean) => {
    try {
      await onChange(await api<ShootDetail>(`/shoots/${shoot.id}`, { method: "PATCH", body: { subgalleries: on } }));
      toast(on ? "Subgalleries are on" : "Subgalleries are off");
    } catch (err) {
      toast(err instanceof Error ? err.message : "That didn't save.", "bad");
    }
  };
  const toggleIncluded = async (id: string, on: boolean) => {
    try {
      await api(`/shoots/${id}`, { method: "PATCH", body: { showOnMaster: on } });
      await onChange(await api<ShootDetail>(`/shoots/${shoot.id}`));
    } catch (err) {
      toast(err instanceof Error ? err.message : "That didn't save.", "bad");
    }
  };
  const go = async (e: FormEvent) => {
    e.preventDefault();
    await add.submit();
  };

  if (shoot.parent) return null;

  if (shoot.kind !== "group_day") {
    return (
      <Panel title="Group day" description="Photographing many people in one block, such as office headshots or a mini-session day? Give each person their own gallery and keep it all in one place.">
        {convert.error ? <Callout tone="bad">{convert.error}</Callout> : null}
        <Button icon="plus" loading={convert.busy} onClick={() => void convert.submit()}>
          Make this a group day
        </Button>
      </Panel>
    );
  }

  return (
    <>
      <Panel
        title={`People${shoot.children.length ? ` (${shoot.children.length})` : ""}`}
        description="Each person gets their own shoot, folder, and gallery."
        actions={
          <Button size="sm" onClick={() => setPasting(true)}>
            Paste a list
          </Button>
        }
      >
        {shoot.children.length === 0 ? (
          <p className="hint">Nobody yet. Add people below as they book or arrive, or paste a list of names and emails. You can also name people later from their photos.</p>
        ) : (
          <ul aria-label="People on this day" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 2 }}>
            {shoot.children.map((c) => (
              <li key={c.id} style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, padding: "8px 0", borderBottom: "1px solid var(--line, rgba(0,0,0,.08))" }}>
                <Link to={`/studio/shoots/${c.id}`} style={{ flex: "1 1 180px", minWidth: 0, overflowWrap: "anywhere" }}>
                  <b>{c.subject}</b>
                  {c.email ? <small style={{ display: "block", opacity: 0.7 }}>{c.email}</small> : null}
                </Link>
                <button
                  type="button"
                  className="chip-button"
                  aria-pressed={c.showOnMaster}
                  aria-label={`${c.subject}: ${c.showOnMaster ? "in subgalleries. Choose to leave out." : "not in subgalleries. Choose to include."}`}
                  onClick={() => void toggleIncluded(c.id, !c.showOnMaster)}
                >
                  <StatusChip tone={c.showOnMaster ? "ok" : "neutral"}>{c.showOnMaster ? "In subgalleries" : "Not in subgalleries"}</StatusChip>
                </button>
                <StatusChip tone={SHOOT_STATUS[c.status].tone}>{SHOOT_STATUS[c.status].label}</StatusChip>
                <Button size="sm" variant="ghost" className="icon" icon="trash" aria-label={`Remove ${c.subject} from this day`} onClick={() => setRemoving({ id: c.id, subject: c.subject })} />
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={go} className="form-grid" noValidate style={{ marginTop: 12 }}>
          {add.error ? (
            <div className="span-2">
              <Callout tone="bad">{add.error}</Callout>
            </div>
          ) : null}
          <Field label="Name or family" hint="Or the family name for a mini session.">
            {(p) => <TextInput {...p} autoComplete="off" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Field label="Email" hint="Optional. A matching client is reused.">
            {(p) => <TextInput {...p} type="email" autoComplete="off" value={email} maxLength={200} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
          <label className="span-2 include-check">
            <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} />
            <span>
              <b>Include in Master Gallery</b>
              <small>Shows this person's gallery as a folder on the day's gallery. Untick to leave them out.</small>
            </span>
          </label>
          <div className="form-actions span-2">
            <Button type="submit" variant="primary" icon="plus" loading={add.busy} disabled={!name.trim()}>
              Add person
            </Button>
          </div>
        </form>
      </Panel>

      <Panel
        title="Subgalleries"
        description="Show each person's gallery as a folder on this day's gallery page. Visitors use the day's gallery link, password and end date. Each person's own watermark and download lock still apply."
        actions={<StatusChip tone={shoot.subgalleries ? "ok" : "neutral"}>{shoot.subgalleries ? "On" : "Off"}</StatusChip>}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <Switch label="Show people's galleries on this gallery" checked={shoot.subgalleries} onChange={(v) => void setSubgalleries(v)} />
          <b aria-hidden="true">Show people's galleries on this gallery</b>
        </div>
        <p className="hint" style={{ margin: "10px 0 0" }}>
          {shoot.subgalleries
            ? shoot.children.length
              ? `${shoot.children.filter((c) => c.showOnMaster).length} of ${shoot.children.length} people included. A folder appears once that person's gallery is published.`
              : "Nobody is included yet. People you add are included by default."
            : "Off: no folders show. Turn it on to show the people marked “In subgalleries”."}
        </p>
      </Panel>

      <GroupDayBilling shoot={shoot} onChange={onChange} />

      <RemoveDialog
        dayId={shoot.id}
        person={removing}
        onClose={() => setRemoving(null)}
        onDone={async (message) => {
          setRemoving(null);
          await onChange(await api<ShootDetail>(`/shoots/${shoot.id}`));
          toast(message);
        }}
      />

      <PasteDialog open={pasting} shootId={shoot.id} onClose={() => setPasting(false)} onDone={async () => { setPasting(false); await onChange(await api<ShootDetail>(`/shoots/${shoot.id}`)); }} />
    </>
  );
}

/** Shown on a person's own shoot: where they sit in the day, and whether the day's gallery shows them as a subgallery. */
export function GroupDayMember({ shoot, onChange }: { shoot: ShootDetail; onChange: (next: ShootDetail) => void | Promise<void> }) {
  const toast = useToast();
  if (!shoot.parent) return null;
  const patch = async (body: Record<string, unknown>) => {
    try {
      await onChange(await api<ShootDetail>(`/shoots/${shoot.id}`, { method: "PATCH", body }));
    } catch (err) {
      toast(err instanceof Error ? err.message : "That didn't save.", "bad");
    }
  };
  return (
    <Panel title="Group day" description={`Part of ${shoot.parent.subject}.`}>
      <p style={{ margin: "0 0 8px" }}>
        <Link to={`/studio/shoots/${shoot.parent.id}`}>Open {shoot.parent.subject}</Link>
      </p>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <Switch label="Include in Master Gallery" checked={shoot.showOnMaster} onChange={(v) => void patch({ showOnMaster: v })} />
        <b aria-hidden="true">Include in Master Gallery</b>
      </div>
      <Field label="People in this shoot" hint="A family of four is 4. Used when shared costs are split by headcount.">
        {(p) => <TextInput {...p} type="number" min={1} max={99} value={shoot.headcount} onChange={(e) => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= 1 && n <= 99) void patch({ headcount: n }); }} />}
      </Field>
      <Field label="Billing">
        {(p) => (
          <select {...p} className="input" value={shoot.billTo} onChange={(e) => void patch({ billTo: e.target.value })}>
            {(Object.keys(BILLING) as Array<keyof typeof BILLING>).map((k) => (
              <option key={k} value={k}>
                {BILLING[k]}
              </option>
            ))}
          </select>
        )}
      </Field>
    </Panel>
  );
}

function PasteDialog({ open, shootId, onClose, onDone }: { open: boolean; shootId: string; onClose: () => void; onDone: () => void | Promise<void> }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [result, setResult] = useState<{ added: number; reused: number; duplicates: number; skipped: string[]; problems: string[] } | null>(null);
  const run = useSubmit(async () => {
    const r = await api<NonNullable<typeof result>>(`/shoots/${shootId}/people/import`, { method: "POST", body: { text } });
    setResult(r);
    if (!r.skipped.length && !r.problems.length) {
      toast(`${r.added} ${r.added === 1 ? "person" : "people"} added`);
      setText("");
      setResult(null);
      await onDone();
    }
  });
  const close = () => {
    const changed = result && result.added > 0;
    setText("");
    setResult(null);
    if (changed) void onDone();
    else onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title="Paste a list of people"
      description="One person per line: a name, then an email if you have one. Copying two columns from a spreadsheet works. Everyone is included in Subgalleries."
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {result ? "Done" : "Cancel"}
          </Button>
          <Button variant="primary" loading={run.busy} disabled={!text.trim()} onClick={() => void run.submit()}>
            Add people
          </Button>
        </>
      }
    >
      <div className="stack">
        {run.error ? <Callout tone="bad">{run.error}</Callout> : null}
        {result ? (
          <Callout tone={result.skipped.length || result.problems.length ? "warn" : "ok"} title={`${result.added} added${result.reused ? `, ${result.reused} matched to existing clients` : ""}${result.duplicates ? `, ${result.duplicates} already on the list` : ""}`}>
            {[...result.skipped.map((s) => `Skipped: ${s}`), ...result.problems].join("\n")}
          </Callout>
        ) : null}
        <Field label="People">{(p) => <TextArea {...p} rows={8} value={text} placeholder={"Priya Nair, priya@example.com\nMarcus Webb, marcus@example.com"} onChange={(e) => setText(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}

interface RemovalCheck {
  files: number;
  galleries: number;
  orders: number;
  contracts: number;
  questionnaires: number;
  bookings: number;
  inUse: boolean;
}

/** Removing someone with nothing attached deletes them. Anyone with photos or records is only taken off the day, and the dialog says so before it happens. */
function RemoveDialog({ dayId, person, onClose, onDone }: { dayId: string; person: { id: string; subject: string } | null; onClose: () => void; onDone: (message: string) => void | Promise<void> }) {
  const [check, setCheck] = useState<RemovalCheck | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    setCheck(null);
    setLoadError(null);
    if (!person) return;
    let live = true;
    api<RemovalCheck>(`/shoots/${dayId}/people/${person.id}/removal`)
      .then((r) => live && setCheck(r))
      .catch((err) => live && setLoadError(err instanceof Error ? err.message : "Couldn't check what's attached to this person."));
    return () => {
      live = false;
    };
  }, [dayId, person]);
  const run = useSubmit(async () => {
    if (!person) return;
    const r = await api<{ removed: boolean }>(`/shoots/${dayId}/people/${person.id}`, { method: "DELETE" });
    await onDone(r.removed ? `${person.subject} removed` : `${person.subject} taken off this day. Their shoot and photos are kept.`);
  });
  const parts = check
    ? ([
        [check.files, "photo or file", "photos and files"],
        [check.galleries, "gallery", "galleries"],
        [check.orders, "quote or invoice", "quotes and invoices"],
        [check.contracts, "contract", "contracts"],
        [check.questionnaires, "questionnaire", "questionnaires"],
        [check.bookings, "booking", "bookings"],
      ] as const)
        .filter(([n]) => n > 0)
        .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`)
    : [];
  return (
    <Dialog
      open={!!person}
      onClose={onClose}
      title={person ? `Remove ${person.subject}?` : "Remove person"}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Keep on this day
          </Button>
          <Button variant={check?.inUse ? "primary" : "danger"} loading={run.busy} disabled={!check} onClick={() => void run.submit()}>
            {check?.inUse ? "Take off this day" : "Remove"}
          </Button>
        </>
      }
    >
      <div className="stack">
        {run.error ? <Callout tone="bad">{run.error}</Callout> : null}
        {loadError ? <Callout tone="bad">{loadError}</Callout> : null}
        {!check && !loadError ? <p className="hint">Checking what's attached…</p> : null}
        {check && !check.inUse ? <p style={{ margin: 0 }}>They have no photos or records yet, so they will be deleted from this day along with their empty folders. Their client record stays.</p> : null}
        {check?.inUse ? (
          <Callout tone="warn" title="They have photos or records, so nothing will be deleted">
            {`${person?.subject} has ${parts.join(", ") || "files that couldn't be checked"}. They'll come off this day's list and become an ordinary shoot, and their photos and folder stay as they are.`}
          </Callout>
        ) : null}
      </div>
    </Dialog>
  );
}
