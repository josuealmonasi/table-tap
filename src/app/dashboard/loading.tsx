import { Skeleton } from "@/components/ui/Skeleton";
import { navItemsFor } from "@/lib/nav";
import Breadcrumb from "@/components/layout/Breadcrumb";

export default function DashboardLoading() {
  return (
    <div className="tt-dash">
      <div className="container">
        <header className="tt-dash-head">
          <Breadcrumb trail={[{ labelKey: "nav.dashboard" }]} />
        </header>

        <div
          className="tt-section"
          style={{ display: "flex", flexDirection: "column", gap: "var(--tt-space-3)" }}
        >
          <Skeleton width={120} height={18} />
          <Skeleton width="100%" height={44} radius={12} />
          <Skeleton width="100%" height={44} radius={12} />
        </div>

        <div className="tt-tiles" style={{ marginTop: "var(--tt-space-4)" }}>
          {Array.from({ length: navItemsFor("owner").length }).map((_, i) => (
            <div
              key={i}
              className="tt-skel-tile"
              style={{ display: "flex", flexDirection: "column", gap: "var(--tt-space-2)" }}
            >
              <Skeleton width={34} height={34} radius={8} />
              <Skeleton width="50%" height={16} />
              <Skeleton width="80%" height={12} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
