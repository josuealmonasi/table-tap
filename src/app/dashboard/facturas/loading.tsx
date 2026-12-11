import { Skeleton } from "@/components/ui/Skeleton.react-component";
import { STATUSES } from "@/lib/facturas/reads";
import { messagesFor } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n/server";

export default async function Loading() {
  const copy = messagesFor(await getLocale()).facturasStaff;
  return <div className="tt-dash" aria-hidden="true">
    <div className="tt-facturas-shell">
      <header className="tt-dash-head">
        <h1 className="tt-skeleton tt-facturas-placeholder"><span>{copy.title}</span></h1>
        <span className="tt-btn tt-btn-outline tt-skeleton tt-facturas-placeholder"><span>{copy.export}</span></span>
      </header>
      <div className="tt-facturas-controls">
        {STATUSES.map(status => <span key={status} className="tt-btn tt-btn-sm tt-btn-outline tt-skeleton tt-facturas-placeholder">
          <span>{copy.statuses[status]}</span>
        </span>)}
      </div>
      <section className="tt-section tt-facturas-stack">
        <h2 className="tt-skeleton tt-facturas-placeholder"><span>{copy.inbox}</span></h2>
        <p><Skeleton width="14rem" height="1em" /></p>
      </section>
    </div>
  </div>;
}
