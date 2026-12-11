import { ListSkeleton, Skeleton } from "@/components/ui/Skeleton.react-component";

export default function Loading() {
  return (
    <div className="tt-dash">
      <div className="container">
        <header className="tt-dash-head">
          <Skeleton width={140} height={20} />
        </header>
        <section className="tt-section">
          <Skeleton width={180} height={24} className="tt-mb-2" />
          <Skeleton width="70%" height={14} className="tt-mb-3" />
          <ListSkeleton rows={3} />
        </section>
        {/* Pedidos y cuentas, then the activity: the page below the queue. */}
        <section className="tt-section">
          <Skeleton width={200} height={24} className="tt-mb-2" />
          <Skeleton width="50%" height={14} className="tt-mb-3" />
          <ListSkeleton rows={5} />
        </section>
      </div>
    </div>
  );
}
