import { useEffect } from "react";
import { Icon } from "@openportrait/ui";

/**
 * The organisation's page was replaced by Subgalleries on the day's own gallery. Old links land here for every address under
 * /d/, and say only that the page has moved, so a visitor learns nothing about whether the link was ever valid.
 */
export function DayPage() {
  useEffect(() => {
    document.title = "This page has moved";
    const robots = Object.assign(document.head.appendChild(document.createElement("meta")), { name: "robots", content: "noindex" });
    return () => robots.remove();
  }, []);
  return (
    <div className="client t-light boot" role="main">
      <div className="placeholder">
        <Icon name="image" />
        <h2>This page has moved</h2>
        <p>Ask your photographer for the gallery link.</p>
      </div>
    </div>
  );
}
