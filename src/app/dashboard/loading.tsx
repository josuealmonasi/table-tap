import { Skeleton } from "@/components/ui/Skeleton.react-component";
import { navItemsFor } from "@/lib/nav";
import Breadcrumb from "@/components/layout/Breadcrumb.react-component";

export default function DashboardLoading() {
  return (
    <div className="tt-dash">
      <div className="container">
        <header className="tt-dash-head">
          <Breadcrumb trail={[{ labelKey: "nav.dashboard" }]} />
        </header>

        <div
          className="tt-section tt-flex tt-flex-col tt-gap-3"
        >
          <Skeleton width={120} height={18} />
          <Skeleton width="100%" height={44} radius={12} />
          <Skeleton width="100%" height={44} radius={12} />
        </div>

        <div className="tt-tiles tt-mt-4">
          {Array.from({ length: navItemsFor("owner").length }).map((_, i) => (
            <div
              key={i}
              className="tt-skel-tile tt-flex tt-flex-col tt-gap-2"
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
