# Inline style cleanup, batch 1

Direct-folder counts from `style={{` matches, reported as files and occurrences.
- `src/components/customer/` — 33 → 0 files, 112 → 0 occurrences.
- `src/components/dashboard/` — 28 → 3 files, 119 → 5 occurrences.
- `src/components/dashboard/menu/` — 23 → 1 files, 85 → 1 occurrences.
- Total — 84 → 4 files, 316 → 6 occurrences. Six data-driven color and transform styles remain.

Changed files (component names below use the `.tsx` extension).
- `customer/` — BillActions, BillExtras, BillSection, BillSheet, BillTotals, CartCheckoutActions, CartLineRow, CartOverlay, CartScreen, ComboCard, ComboDetailScreen, CouponBox, CoverBanner, DietFilterSheet, ItemDetailScreen, LoyaltyOffer, MenuItemRow, MenuScreen, MenuSideNav, MenuSkeleton, ModifierGroup, NoticeModal,
  OrderStatusTimeline, OrderTotals, OwingElsewhereModal, RateDishesSheet, ReceiptPrint, ReceiptPrompt, TipPicker, TrackedItemsCard, TrackerBody, TrackerPayState, TrackerSkeleton
- `dashboard/` — AmbiguousCodeNotice, BillApprovals, BillDiscountDialog, BillsPanel, CollectionAmount, CouponCodePicker, DashboardHome, ManualReturnAttribution, OpenBillSummary, OrderCard, OrderDetailDialog, OrderHistory, OrderLineAdditions, OrderRefunds, OrderReturn, OrdersBoard, PaymentAttribution, QrScanner,
  RefundsDue, SettleBillLines, SettleTableDialog, SetupChecklist, SupportQueue, SupportRecords, TableCalculator, TicketWait, TillCard, WriteOffDialog
- `dashboard/menu/` — AddonForm, AddonRow, AddonsPanel, BulkBar, DietaryPanel, DietaryTagForm, DishPhotoField, IconGroupForm, IconGroupsPanel, IconPicker, ImportMenuDialog, MenuEditor, MenuRow, MenuSwitcher, MenusPanel, ModifiersEditor, MoveToSection, ProductChips, ProductForm, ProductRow, ProductStockFields, ScheduleDialog,
  SectionEditor
- Shared files — `src/app/globals.css` and `src/components/ui/Skeleton.tsx`.

Spacing snaps (ties go away from zero).
- `CartCheckoutActions` secondary button top margin — 10px → 12px (`--tt-space-3`).
- `DietaryPanel` and `IconGroupsPanel` description top margins — 2px → 4px (`--tt-space-1`).
- `ProductRow` description vertical margins — 2px → 4px (`--tt-space-1`).
- `ProductForm` skips-kitchen hint top margin — −2px → −4px (negative `--tt-space-1`).

Checks pending final rerun.
Live layout and dialog gates were skipped under the no-DB instruction. The offline Chromium attempt was blocked at launch by the sandbox.
