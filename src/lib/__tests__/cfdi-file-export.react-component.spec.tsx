import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readCfdiFile, recordCfdiFile } from "@/lib/facturas/files";
import { invoiceCsvCell, invoiceMonth } from "@/lib/facturas/export";
import type { FacturasStaff } from "@/lib/facturas/staff";

const pdf = Buffer.from("%PDF-1.7\n%%EOF");
const req = (body: BodyInit) => new Request("https://test", {
  method: "POST", body, headers: { "Content-Type": "application/octet-stream" },
});

describe("staff invoice documents", () => {
  it("enforces per-kind size, including streams without a content length", async () => {
    expect(await readCfdiFile(req(pdf), "pdf")).toEqual(pdf);
    const limit = 5 * 1024 * 1024;
    const atMax = Buffer.alloc(limit);
    pdf.copy(atMax);
    expect((await readCfdiFile(req(atMax), "pdf"))?.length).toBe(limit);
    expect(await readCfdiFile(req(Buffer.concat([atMax, pdf])), "pdf")).toBeNull();
    const xml = '<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4">';
    expect(await readCfdiFile(req(xml + "a".repeat(1024 * 1024)), "xml")).toBeNull();
    expect(await readCfdiFile(req(xml + "</cfdi:Comprobante>"), "xml")).not.toBeNull();
    expect(await readCfdiFile(req('<!DOCTYPE Comprobante><Comprobante />'), "xml")).toBeNull();
    expect(await readCfdiFile(req("<html>not a PDF</html>"), "pdf")).toBeNull();
  });

  it("checks tenant and state before writing, and retries only identical stored bytes", async () => {
    const maybeSingle = vi.fn();
    const registration = vi.fn().mockResolvedValue({ data: null, error: null });
    const eq = vi.fn().mockReturnThis();
    const upsert = vi.fn().mockResolvedValue({ error: null });
    const upload = vi.fn().mockResolvedValue({ error: { message: "object exists" } });
    const download = vi.fn();
    const staff = {
      db: {
        from: (table: string) => table === "cfdi_files"
          ? { select: () => ({ eq, maybeSingle: registration }), upsert }
          : { select: () => ({ eq, maybeSingle }) },
        rpc: vi.fn().mockResolvedValue({ data: true, error: null }),
        storage: { from: () => ({ upload, download }) },
      },
      restaurant: { id: "tenant" }, userId: "staff",
    } as unknown as FacturasStaff;
    maybeSingle.mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: { status: "issued" }, error: null })
      .mockResolvedValue({ data: { status: "in_progress" }, error: null });
    expect(await recordCfdiFile(staff, "request", "pdf", pdf)).toBe("not_found");
    expect(eq).toHaveBeenCalledWith("restaurant_id", "tenant");
    expect(await recordCfdiFile(staff, "request", "pdf", pdf)).toBe("illegal");
    expect(upload).not.toHaveBeenCalled();

    registration.mockResolvedValueOnce({ data: { bytes: pdf.length, sha256: "0".repeat(64), purged_at: null }, error: null });
    expect(await recordCfdiFile(staff, "request", "pdf", pdf)).toBe("file_conflict");
    expect(upload).not.toHaveBeenCalled();

    download.mockResolvedValueOnce({ data: new Blob(["different content"]), error: null });
    expect(await recordCfdiFile(staff, "request", "pdf", pdf)).toBe("file_conflict");
    expect(upsert).not.toHaveBeenCalled();

    download.mockResolvedValueOnce({ data: new Blob([new Uint8Array(pdf)]), error: null });
    expect(await recordCfdiFile(staff, "request", "pdf", pdf)).toBe("ok");
    expect(upload).toHaveBeenCalledWith("tenant/request/pdf", pdf, { contentType: "application/pdf", upsert: false });
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      request_id: "request", restaurant_id: "tenant", object_key: "tenant/request/pdf", bytes: pdf.length,
      sha256: createHash("sha256").update(pdf).digest("hex"),
    }), { onConflict: "request_id,kind", ignoreDuplicates: true });
  });
});

describe("invoice month export", () => {
  it("uses the restaurant clock at the UTC month boundary", () => {
    expect(invoiceMonth(new Date("2026-12-01T02:00:00Z"), "America/Mexico_City")).toEqual({
      month: "2026-11", from: "2026-11-01T06:00:00.000Z", to: "2026-12-01T06:00:00.000Z",
    });
  });

  it("quotes cells and prevents spreadsheet formulas in customer-supplied data", () => {
    expect(invoiceCsvCell('Name, "Test"')).toBe('"Name, ""Test"""');
    for (const cell of ["=1", " +1", "\t@1", "-1", "\rtest"]) {
      expect(invoiceCsvCell(cell)).toBe(`"'${cell}"`);
    }
  });
});
