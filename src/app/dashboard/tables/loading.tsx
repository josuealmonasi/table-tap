import { Skeleton } from "@/components/ui/Skeleton.react-component";
import { QrCardSkeleton, SectionSkeletonCard } from "@/components/ui/DashSkeletons.react-component";
import Breadcrumb from "@/components/layout/Breadcrumb.react-component";

/**
 * Shaped like Tables & QR: the restaurant-wide QR card, then the per-table
 * list. Both sections are full width on every breakpoint, and each row is a
 * real .tt-qr-card, so the placeholder follows the same grid the tables do.
 */
export default function TablesLoading() {
  return (
    <div className="tt-dash">
      <div className="container">
        <header className="tt-dash-head">
          <Breadcrumb
            trail={[{ labelKey: "nav.dashboard", href: "/dashboard" }, { labelKey: "nav.tables" }]}
          />
        </header>

        <SectionSkeletonCard headWidth={170}>
          <Skeleton width="60%" height={12} className="tt-mt-0 tt-mb-4" />
          <QrCardSkeleton />
        </SectionSkeletonCard>

        <div className="tt-mt-4">
          <SectionSkeletonCard headWidth={140}>
            <Skeleton width="100%" height={43} radius={999} className="tt-mb-4" />
            <div className="tt-add-above tt-flex tt-gap-3">
              <Skeleton width="100%" height={44} radius={10} />
              <Skeleton width={130} height={44} radius={10} />
            </div>
            <div className="tt-table-list">
              {Array.from({ length: 3 }).map((_, i) => (
                <QrCardSkeleton key={i} />
              ))}
            </div>
          </SectionSkeletonCard>
        </div>
      </div>
    </div>
  );
}
