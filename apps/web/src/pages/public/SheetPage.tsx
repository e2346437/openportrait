import { useEffect } from "react";
import { useParams } from "react-router";
import { Button, Spinner } from "@openportrait/ui";
import { SheetDocument, type SheetData } from "../../components/SheetDocument.js";
import { publicApi } from "../../lib/api.js";
import { useLoad } from "../../lib/useLoad.js";
import { PublicMessage } from "./PublicShell.js";

/** The page behind a shared run sheet link: read-only, no sign-in, nothing from the back office. */
export function SheetPage() {
  const { token = "" } = useParams();
  const { data, error, loading } = useLoad<SheetData>(`/sheet/${encodeURIComponent(token)}`, { api: publicApi });
  useEffect(() => {
    if (data?.studioName) document.title = `${data.subject} · ${data.studioName}`;
  }, [data]);
  if (loading && !data) return <div className="pub"><main className="pub-card"><Spinner label="Loading" /></main></div>;
  if (error || !data) return <PublicMessage title="This link isn't working">It may have been turned off or mistyped. Ask the studio to send you a new one.</PublicMessage>;
  return (
    <div className="run-sheet public-sheet">
      <div className="run-bar no-print">
        <span />
        <Button icon="note" onClick={() => window.print()}>
          Print
        </Button>
      </div>
      <SheetDocument sheet={data} photoSrc={(pid) => `/api/public/sheet/${encodeURIComponent(token)}/photo/${pid}`} />
    </div>
  );
}
