import { Skeleton } from "@/components/ui/Skeleton.react-component";
import {
  FormSkeleton,
  LogRowsSkeleton,
  SectionSkeletonCard,
  StaffTableSkeleton,
} from "@/components/ui/DashSkeletons.react-component";
import Breadcrumb from "@/components/layout/Breadcrumb.react-component";

/**
 * Shaped like the Staff page: team table + add-login form, then the activity
 * log. The .tt-cols wrapper matters — the real page is two columns from 1025px
 * up, so a stacked placeholder would rearrange the moment the data lands.
 */
export default function StaffLoading() {
  return (
    <div className="tt-dash">
      <div className="container">
        <header className="tt-dash-head">
          <Breadcrumb
            trail={[{ labelKey: "nav.dashboard", href: "/dashboard" }, { labelKey: "nav.staff" }]}
          />
        </header>

        <div className="tt-cols">
          <SectionSkeletonCard headWidth={120}>
            <StaffTableSkeleton rows={3} />
            <div className="tt-mt-4">
              <Skeleton width={130} height={15} className="tt-mb-3" />
              <FormSkeleton fields={3} />
            </div>
          </SectionSkeletonCard>

          <SectionSkeletonCard headWidth={150}>
            <LogRowsSkeleton rows={5} />
          </SectionSkeletonCard>
        </div>
      </div>
    </div>
  );
}
