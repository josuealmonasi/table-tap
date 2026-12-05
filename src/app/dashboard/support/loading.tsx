import { ListSkeleton, Skeleton } from "@/components/ui/Skeleton";

export default function Loading() {
  return (
    <div className="tt-dash">
      <div className="container">
        <header className="tt-dash-head">
          <Skeleton width={140} height={20} />
        </header>
        <section className="tt-section">
          <Skeleton width={180} height={24} style={{ marginBottom: 8 }} />
          <Skeleton width="70%" height={14} style={{ marginBottom: 12 }} />
          <ListSkeleton rows={3} />
        </section>
      </div>
    </div>
  );
}
