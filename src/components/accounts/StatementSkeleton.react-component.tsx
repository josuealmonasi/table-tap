import { Skeleton } from "@/components/ui/Skeleton.react-component";

/** The statement's shape while it loads: name, balance, a day of charges, the buttons. */
export default function StatementSkeleton() {
  return (
    <div className="tt-login-card tt-statement-card" aria-busy="true">
      <Skeleton width="40%" height={14} />
      <Skeleton width="70%" height={30} className="tt-mt-2 tt-mb-2" />
      <Skeleton width="50%" height={24} className="tt-mb-4" />
      <Skeleton width="100%" height={18} className="tt-mb-2" />
      <Skeleton width="100%" height={56} radius={10} className="tt-mb-2" />
      <Skeleton width="100%" height={56} radius={10} className="tt-mb-4" />
      <Skeleton width="100%" height={48} radius={12} className="tt-mb-2" />
      <Skeleton width="100%" height={48} radius={12} />
    </div>
  );
}
