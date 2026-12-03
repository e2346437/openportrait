import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { Avatar, Button, Callout, EmptyState, Icon, PageHeader, Panel, StatusChip, TextInput } from "@openportrait/ui";
import { ContactDialog } from "../../components/ContactDialog.js";
import type { ContactSummary, OrganisationSummary } from "../../lib/types.js";
import { useDebounced, useLoad } from "../../lib/useLoad.js";

const PAGE = 50;

export function ClientsPage() {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("");
  const [archived, setArchived] = useState(false);
  const [view, setView] = useState<"people" | "companies">("people");
  const [limit, setLimit] = useState(PAGE);
  const [adding, setAdding] = useState(false);
  const term = useDebounced(q.trim());
  const params = new URLSearchParams({ limit: String(limit) });
  if (term) params.set("q", term);
  if (tag) params.set("tag", tag);
  if (archived) params.set("archived", "true");
  const companies = view === "companies";
  const { data, error, loading } = useLoad<{ total: number; items: ContactSummary[] }>(companies ? null : `/contacts?${params}`);
  const orgParams = new URLSearchParams({ kind: "company", limit: String(limit) });
  if (term) orgParams.set("q", term);
  const { data: orgData, error: orgError, loading: orgLoading } = useLoad<{ total: number; items: OrganisationSummary[] }>(companies ? `/households/overview?${orgParams}` : null);
  const { data: tagData } = useLoad<{ tags: Array<{ name: string; contacts: number }> }>("/tags");

  const filtered = Boolean(term || tag || archived);
  const items = data?.items ?? [];

  return (
    <>
      <PageHeader
        title="Clients"
        description="Everyone you've worked with or might. Open a person to see their inquiries, shoots and notes."
        actions={
          <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>
            Add contact
          </Button>
        }
      />

      <div className="toolbar">
        <div className="search">
          <Icon name="search" />
          <TextInput type="search" aria-label="Search clients" placeholder="Search by name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="seg" role="group" aria-label="Show people or companies">
          <button type="button" aria-pressed={!companies} onClick={() => { setView("people"); setLimit(PAGE); }}>
            People
          </button>
          <button type="button" aria-pressed={companies} onClick={() => { setView("companies"); setArchived(false); setTag(""); setLimit(PAGE); }}>
            Companies
          </button>
        </div>
        {!companies && tagData && tagData.tags.length > 0 ? (
          <select className="input" style={{ width: "auto" }} aria-label="Filter by tag" value={tag} onChange={(e) => setTag(e.target.value)}>
            <option value="">All tags</option>
            {tagData.tags.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name} ({t.contacts})
              </option>
            ))}
          </select>
        ) : null}
        {!companies ? (
        <div className="seg" role="group" aria-label="Show">
          <button type="button" aria-pressed={!archived} onClick={() => setArchived(false)}>
            Active
          </button>
          <button type="button" aria-pressed={archived} onClick={() => setArchived(true)}>
            Archived
          </button>
        </div>
        ) : null}
      </div>

      {companies ? <CompaniesList data={orgData} error={orgError} loading={orgLoading} term={term} limit={limit} onMore={() => setLimit(limit + PAGE)} onClear={() => setQ("")} /> : null}

      {!companies && error ? <Callout tone="bad" title="Couldn't load your clients">{error}</Callout> : null}

      {!companies ? (
      <Panel flush>
        {data === null && !error ? (
          <div className="rows" aria-busy="true" aria-label="Loading clients">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="row">
                <div className="skeleton" style={{ width: 36, height: 36, borderRadius: "50%" }} />
                <div className="grow">
                  <div className="skeleton" style={{ height: 14, width: "40%" }} />
                  <div className="skeleton" style={{ height: 12, width: "25%", marginTop: 6 }} />
                </div>
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          filtered ? (
            <EmptyState icon="search" title={archived && !term && !tag ? "No archived clients" : "No one matches"} action={<Button onClick={() => { setQ(""); setTag(""); setArchived(false); }}>Clear filters</Button>}>
              {archived && !term && !tag ? "Clients you archive show up here, with their history intact." : "Try a different spelling, or search by email or phone."}
            </EmptyState>
          ) : (
            <EmptyState icon="users" title="No clients yet" action={<Button variant="primary" icon="plus" onClick={() => setAdding(true)}>Add your first contact</Button>}>
              Contacts also appear here automatically when someone sends an inquiry. Add one yourself to get started.
            </EmptyState>
          )
        ) : (
          <div className="rows">
            {items.map((c) => (
              <Link key={c.id} to={`/studio/clients/${c.id}`} className="row">
                <Avatar name={c.name} />
                <span className="grow">
                  <b>{c.name}</b>
                  <span>{[c.organisation?.kind === "company" ? c.organisation.name : c.company && c.company !== c.name ? c.company : null, c.email, c.phone].filter(Boolean).join(" · ") || "No contact details yet"}</span>
                </span>
                {c.tags.length ? (
                  <span className="aside">
                    {c.tags.slice(0, 2).map((t) => (
                      <StatusChip key={t}>{t}</StatusChip>
                    ))}
                    {c.tags.length > 2 ? <span className="muted">+{c.tags.length - 2}</span> : null}
                  </span>
                ) : null}
              </Link>
            ))}
          </div>
        )}
      </Panel>
      ) : null}

      {!companies && data && data.total > items.length ? (
        <div style={{ display: "flex", justifyContent: "center" }}>
          <Button loading={loading} onClick={() => setLimit(limit + PAGE)}>
            Show more ({data.total - items.length} left)
          </Button>
        </div>
      ) : !companies && data && data.total > 0 ? (
        <p className="hint" style={{ textAlign: "center" }}>
          {data.total} {data.total === 1 ? "client" : "clients"}
        </p>
      ) : null}

      <ContactDialog open={adding} onClose={() => setAdding(false)} onSaved={(c) => navigate(`/studio/clients/${c.id}`)} />
    </>
  );
}

function CompaniesList({ data, error, loading, term, limit, onMore, onClear }: { data: { total: number; items: OrganisationSummary[] } | null; error: string | null; loading: boolean; term: string; limit: number; onMore: () => void; onClear: () => void }) {
  if (error) return <Callout tone="bad" title="Couldn't load your companies">{error}</Callout>;
  const items = data?.items ?? [];
  return (
    <>
      <Panel flush>
        {data === null ? (
          <div className="rows" aria-busy="true" aria-label="Loading companies">
            {[0, 1, 2].map((i) => (
              <div key={i} className="row">
                <div className="skeleton" style={{ width: 36, height: 36, borderRadius: "50%" }} />
                <div className="grow">
                  <div className="skeleton" style={{ height: 14, width: "40%" }} />
                  <div className="skeleton" style={{ height: 12, width: "25%", marginTop: 6 }} />
                </div>
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          term ? (
            <EmptyState icon="search" title="No company matches" action={<Button onClick={onClear}>Clear search</Button>}>
              Try a different spelling.
            </EmptyState>
          ) : (
            <EmptyState icon="building" title="No companies yet">
              Start a new shoot and choose Company, or use Settings, Tidy companies to find company names already saved as people.
            </EmptyState>
          )
        ) : (
          <div className="rows">
            {items.map((o) => {
              const body = (
                <>
                  <span className="avatar company-mark" aria-hidden="true">
                    <Icon name="building" />
                  </span>
                  <span className="grow">
                    <b>{o.name}</b>
                    <span>{o.members.map((m) => m.name).join(", ") + (o.memberCount > 3 ? ` + ${o.memberCount - 3} more` : "") || "No people yet"}</span>
                  </span>
                  <span className="aside">
                    <StatusChip>{o.memberCount} {o.memberCount === 1 ? "person" : "people"}</StatusChip>
                  </span>
                </>
              );
              return o.members[0] ? (
                <Link key={o.id} to={`/studio/clients/${o.members[0].id}`} className="row">
                  {body}
                </Link>
              ) : (
                <div key={o.id} className="row">
                  {body}
                </div>
              );
            })}
          </div>
        )}
      </Panel>
      {data && data.total > items.length ? (
        <div style={{ display: "flex", justifyContent: "center" }}>
          <Button loading={loading} onClick={onMore}>
            Show more ({data.total - items.length} left)
          </Button>
        </div>
      ) : data && data.total > 0 && limit ? (
        <p className="hint" style={{ textAlign: "center" }}>
          {data.total} {data.total === 1 ? "company" : "companies"}
        </p>
      ) : null}
    </>
  );
}
