import { useState } from "react";
import { Avatar, Button, Field, Icon, Spinner, TextInput } from "@openportrait/ui";
import { api } from "../lib/api.js";
import { useDebounced, useLoad } from "../lib/useLoad.js";

export type OrganisationKind = "family" | "company";
export interface PickedOrganisation {
  id: string;
  name: string;
  kind: OrganisationKind;
}

const WORDS: Record<OrganisationKind, { label: string; hint: string; add: (t: string) => string }> = {
  company: { label: "Company", hint: "Search by company name.", add: (t) => `Add “${t}” as a company` },
  family: { label: "Family", hint: "Search by family name, for example Rivera.", add: (t) => `Add “${t}” as a family` },
};

/** Find a family or company by name, or add one without leaving the form. The typed name is saved whole. */
export function OrganisationPicker({ kind, value, onChange, error }: { kind: OrganisationKind; value: PickedOrganisation | null; onChange: (o: PickedOrganisation | null) => void; error?: string | null }) {
  const [q, setQ] = useState("");
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const term = useDebounced(q.trim());
  const w = WORDS[kind];
  const { data, loading } = useLoad<{ items: PickedOrganisation[] }>(value || !term ? null : `/households?kind=${kind}&q=${encodeURIComponent(term)}`);

  if (value) {
    return (
      <div className="field">
        <span className="label">{w.label}</span>
        <div className="picked">
          <Avatar name={value.name} size={32} />
          <b>{value.name}</b>
          <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
            Change
          </Button>
        </div>
      </div>
    );
  }

  const add = async () => {
    setSaving(true);
    setFailure(null);
    try {
      const created = await api<PickedOrganisation>("/households", { body: { name: term, kind } });
      setQ("");
      onChange({ id: created.id, name: created.name, kind });
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "Couldn't save that. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const results = term ? (data?.items ?? []) : [];
  return (
    <div className="field">
      <Field label={w.label} error={error ?? failure} hint={w.hint}>
        {(p) => (
          <div className="search">
            <Icon name="search" />
            <TextInput {...p} type="search" autoComplete="off" autoFocus placeholder="Start typing…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        )}
      </Field>
      {term ? (
        <div className="picker-list" role="listbox" aria-label={`Matching ${kind === "company" ? "companies" : "families"}`}>
          {loading && !results.length ? (
            <div className="picker-note">
              <Spinner label="Searching" /> Searching…
            </div>
          ) : null}
          {results.map((o) => (
            <button key={o.id} type="button" role="option" aria-selected={false} className="picker-item" onClick={() => onChange({ ...o, kind })}>
              <Avatar name={o.name} size={30} />
              <span>
                <b>{o.name}</b>
              </span>
            </button>
          ))}
          <button type="button" className="picker-item add" disabled={saving} onClick={add}>
            <span className="plus">{saving ? <Spinner label="Saving" /> : <Icon name="plus" />}</span>
            <span>
              <b>{w.add(term)}</b>
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
