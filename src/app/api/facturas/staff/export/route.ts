import type { NextRequest } from "next/server";
import { invoiceMonth, readInvoiceCsv } from "@/lib/facturas/export";
import { withFacturasStaff } from "@/lib/facturas/staff";
import { DEFAULT_TIME_ZONE } from "@/lib/open-menus";

export async function GET(req: NextRequest): Promise<Response> {
  return withFacturasStaff(req, async staff => {
    const window = invoiceMonth(new Date(), staff.restaurant.timezone ?? DEFAULT_TIME_ZONE);
    return new Response(await readInvoiceCsv(staff, window), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="invoice-requests-${window.month}.csv"`,
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
