import { MenuItemRowSkeleton, Skeleton } from "@/components/ui/Skeleton";

/**
 * Shaped like the customer menu while it loads.
 *
 * It borrows the real layout classes rather than drawing its own boxes, so it
 * inherits the same breakpoints for free: below 1025px a chip row above a
 * stacked list, above it a 220px sidebar beside a two-column grid. Drawing only
 * the dish cards left the desktop sidebar with nothing holding its place, so it
 * popped in when the data landed and shoved the grid sideways.
 *
 * @param table a table-scoped menu also shows a table badge and service buttons
 */
export default function MenuSkeleton({
  table = false,
  cover = false,
  loyalty = false,
}: {
  table?: boolean;
  /** The menu will show its visit card row; asked before the menu streams. */
  loyalty?: boolean;
  /**
   * Reserve the cover band. Only restaurants that actually show a photo get
   * it — a band held for everyone would be a gap on most menus, which is the
   * same jump in the other direction.
   */
  cover?: boolean;
}) {
  return (
    <div className="tt-root tt-root-wide">
      <div className="tt-cover-stack">
        {/* Same element and ratio as the real banner, so it holds exactly the
            height the photo will take at both breakpoints. */}
        {cover && <div className="tt-cover" />}
        <div className="tt-menu-header">
          {/* With a photo the mark is an avatar straddling its edge; without
              one it is a small square at the top of the header. */}
          <div className="tt-brand-logo">
            <Skeleton
              width={cover ? 64 : 26}
              height={cover ? 64 : 26}
              radius={cover ? 999 : 6}
            />
          </div>
          <div className="tt-row tt-brand-row">
            <Skeleton width={160} height={22} />
            {/* Search sits on the name's line, opposite the name. */}
            <div className="tt-head-controls">
              {/* The scan button, a circle at every width. */}
              <Skeleton width={34} height={34} radius={999} />
              {/* The search is a circle on a phone and a field on a wide
                  screen, so its placeholder has to be both. */}
              <div className="tt-sk-search">
                <Skeleton width="100%" height="100%" radius={999} />
              </div>
              {!cover && <Skeleton width={72} height={34} radius={999} />}
            </div>
          </div>
          {/* The tagline is a line of text 18px tall; a 12px bar is drawn in
              it, not instead of it, or the header comes up 6px short. */}
          <div style={{ marginTop: "var(--tt-space-2)", height: 18, display: "flex", alignItems: "center" }}>
            <Skeleton width={120} height={12} />
          </div>
          {/* The table's badge and its service row, measured off the real
              ones: two pills side by side was 41px short of them, and the
              whole menu jumped down when it landed. */}
          {/* The badge and the visit card's chip share one line, as tall as
              the chip (28px) when there is one and as the badge (23px) when
              not. */}
          {(table || loyalty) && (
            <div className="tt-menu-badges">
              {table && <Skeleton width={76} height={23} radius={999} />}
              {loyalty && <Skeleton width={150} height={28} radius={999} />}
            </div>
          )}
          {table && <Skeleton height={34} radius={999} style={{ marginTop: "var(--tt-space-3)" }} />}
        </div>
      </div>

      {/* Phone and tablet only — the real strip is hidden from 1025px up, where
          the sidebar takes over. Without the class it showed on desktop too. */}
      <div className="tt-menu-sticky">
        <div className="tt-cats">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} width={70} height={30} radius={999} />
          ))}
        </div>
      </div>

      <div className="tt-dish-layout">
        {/* Desktop only, by the same rule as the real one: categories, then the
            dietary filter group beneath. */}
        <aside className="tt-dish-side">
          <div className="tt-side-nav">
            {/* The real links sit flush with 9px of padding and show a category
                name, so full-width bars merged into one blob. Text-width bars
                inside the same padding read as the list they replace. */}
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} style={{ padding: "var(--tt-space-2) var(--tt-space-3)" }}>
                <Skeleton width={`${46 + ((i * 17) % 38)}%`} height={14} />
              </div>
            ))}
          </div>
          <div className="tt-side-group">
            <Skeleton width={90} height={13} />
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} width={`${60 + ((i * 13) % 32)}%`} height={16} />
            ))}
          </div>
        </aside>

        {/* .tt-dish-list is a two-column grid on desktop and a stacked list on a
            phone — exactly what replaces it. Eight rows fill both columns above
            the fold; the surplus scrolls off on a narrow screen. */}
        <div className="tt-dish-list">
          {Array.from({ length: 8 }).map((_, i) => (
            <MenuItemRowSkeleton key={i} />
          ))}
        </div>
      </div>
    </div>
  );
}
