export interface StockItem {
  name: string;
  unit: string;
  onHand: number | null;
  usedLast14Days: number;
}

export function projectStock(items: StockItem[], localToday: string) {
  return items.map(item => {
    // Inventory corrections can offset the window's recorded consumption.
    const avgDaily = Math.max(0, item.usedLast14Days) / 14;
    const noRecentUse = avgDaily === 0;
    const daysLeft = noRecentUse || item.onHand === null ? null : Math.max(0, item.onHand / avgDaily);
    let buyBy: string | null = null;
    if (daysLeft !== null) {
      const day = new Date(`${localToday}T00:00:00Z`);
      day.setUTCDate(day.getUTCDate() + Math.max(0, Math.floor(daysLeft) - 1));
      buyBy = day.toISOString().slice(0, 10);
    }
    return { ...item, avgDaily, daysLeft, buyBy, noRecentUse };
  }).sort((a, b) =>
    Number(a.noRecentUse) - Number(b.noRecentUse) ||
    (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity));
}

export type StockProjection = ReturnType<typeof projectStock>[number];
