import { useMemo, useState } from "react";
import { Button, Callout, EmptyState, Panel, Spinner, StatusChip, useToast } from "@openportrait/ui";
import { api } from "../../lib/api.js";
import { useLoad } from "../../lib/useLoad.js";

interface Person {
  id: string;
  name: string;
  email: string | null;
}
interface Group {
  type: "group";
  name: string;
  contacts: Person[];
  existingId: string | null;
}
interface Misnamed {
  type: "misnamed";
  contact: Person;
  name: string;
}
interface Suggestions {
  groups: Group[];
  misnamed: Misnamed[];
}
type Action = { type: "group"; name: string; contactIds: string[] } | { type: "misnamed"; name: string; contactId: string };

/** Opt-in cleanup of contacts that were set up before families and companies existed. Nothing changes until it is approved here. */
export function TidyCompaniesSettingsPage() {
  const toast = useToast();
  const { data, loading, error, reload } = useLoad<Suggestions>("/households/tidy");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const keyOf = (s: Group | Misnamed) => (s.type === "group" ? `g:${s.name.toLowerCase()}` : `m:${s.contact.id}`);
  const all = useMemo(() => [...(data?.groups ?? []), ...(data?.misnamed ?? [])], [data]);
  const toggle = (k: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const apply = async () => {
    const actions: Action[] = all
      .filter((s) => picked.has(keyOf(s)))
      .map((s) => (s.type === "group" ? { type: "group", name: s.name, contactIds: s.contacts.map((c) => c.id) } : { type: "misnamed", name: s.name, contactId: s.contact.id }));
    if (!actions.length) return;
    setBusy(true);
    setFailure(null);
    try {
      const r = await api<{ companiesCreated: number; peopleMoved: number; converted: number; skipped: number }>("/households/tidy", { body: { actions } });
      const parts = [r.peopleMoved ? `${r.peopleMoved} ${r.peopleMoved === 1 ? "person" : "people"} added to a company` : "", r.converted ? `${r.converted} ${r.converted === 1 ? "name" : "names"} moved to the company field` : "", r.skipped ? `${r.skipped} skipped because they changed since this list was made` : ""].filter(Boolean);
      toast(parts.join(", ") || "Nothing needed changing");
      setPicked(new Set());
      reload();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "Couldn't apply those changes. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <Panel
        title="Tidy companies"
        description="Older contacts keep a company name as plain text, or have a company typed into their name. Tick the ones you want fixed. Nothing changes until you press Apply, and you can skip any row."
        actions={
          <Button variant="primary" onClick={apply} loading={busy} disabled={!picked.size}>
            {picked.size ? `Apply ${picked.size} ${picked.size === 1 ? "change" : "changes"}` : "Apply"}
          </Button>
        }
      >
        {failure ? <Callout tone="bad">{failure}</Callout> : null}
        {error ? <Callout tone="bad">{error}</Callout> : null}
        {loading && !data ? <Spinner label="Looking for companies" /> : null}
        {data && !all.length ? (
          <EmptyState icon="check" title="Nothing to tidy">
            Every contact with a company name is already in a company, and no names look like companies.
          </EmptyState>
        ) : null}
        {all.length ? (
          <ul className="tidy-list">
            {data?.groups.map((g) => (
              <li key={keyOf(g)}>
                <label className="tidy-row">
                  <input type="checkbox" checked={picked.has(keyOf(g))} onChange={() => toggle(keyOf(g))} />
                  <span>
                    <b>{g.name}</b>
                    <small>
                      {g.existingId ? "Add to the company you already have: " : "Make a company and add: "}
                      {g.contacts.map((c) => c.name).join(", ")}
                    </small>
                  </span>
                  <StatusChip tone="info">{g.contacts.length} {g.contacts.length === 1 ? "person" : "people"}</StatusChip>
                </label>
              </li>
            ))}
            {data?.misnamed.map((m) => (
              <li key={keyOf(m)}>
                <label className="tidy-row">
                  <input type="checkbox" checked={picked.has(keyOf(m))} onChange={() => toggle(keyOf(m))} />
                  <span>
                    <b>{m.name}</b>
                    <small>Looks like a company typed into the name fields. Move it to the Company field and clear the first and last name.</small>
                  </span>
                  <StatusChip tone="warn">Name</StatusChip>
                </label>
              </li>
            ))}
          </ul>
        ) : null}
      </Panel>
    </div>
  );
}
