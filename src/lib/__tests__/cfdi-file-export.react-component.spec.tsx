import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import PDFDocument from "pdfkit";
import { NextRequest } from "next/server";
import { POST as uploadFile } from "@/app/api/facturas/staff/files/route";
import { readCfdiFile, recordCfdiFile } from "@/lib/facturas/files";
import { invoiceCsvCell, invoiceMonth } from "@/lib/facturas/export";
import type { FacturasStaff } from "@/lib/facturas/staff";

const { staffAction } = vi.hoisted(() => ({ staffAction: vi.fn() }));
vi.mock("@/lib/facturas/staff", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/facturas/staff")>(),
  withFacturasStaff: (_request: Request, action: unknown) => staffAction(action),
}));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));

const pdf = await new Promise<Buffer<ArrayBuffer>>((resolve, reject) => {
  const document = new PDFDocument({ compress: false });
  const chunks: Buffer[] = [];
  document.on("data", chunk => chunks.push(chunk));
  document.on("end", () => resolve(Buffer.concat(chunks)));
  document.on("error", reject);
  document.text("Invoice").end();
});
const stampUuid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const xml = `<c:Comprobante xmlns:c="http://www.sat.gob.mx/cfd/4">
  <c:Complemento><stamp:TimbreFiscalDigital xmlns:stamp="http://www.sat.gob.mx/TimbreFiscalDigital" UUID="${stampUuid.toUpperCase()}" /></c:Complemento>
</c:Comprobante>`;
const req = (body: BodyInit, length?: number) => new NextRequest(
  "https://test/api/facturas/staff/files?request=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee&kind=pdf", {
    method: "POST", body, headers: {
      "Content-Type": "application/octet-stream", ...(length !== undefined && { "Content-Length": String(length) }),
    },
  },
);

describe("staff invoice documents", () => {
  it("enforces declared and streamed size limits including at the upload route", async () => {
    staffAction.mockImplementation(action => action({}));
    const limit = 5 * 1024 * 1024;
    const atMax = Buffer.alloc(limit, " ");
    pdf.copy(atMax);
    expect(await readCfdiFile(req(atMax), "pdf")).toMatchObject({ outcome: "ok" });
    expect((await uploadFile(req(pdf, limit + 1))).status).toBe(413);
    expect((await uploadFile(req(Buffer.concat([atMax, pdf])))).status).toBe(413);
    expect(await readCfdiFile(req(xml + "a".repeat(1024 * 1024)), "xml")).toEqual({ outcome: "file_too_large" });
  });

  it("requires a PDF cross-reference section and a namespaced XML stamp", async () => {
    expect(await readCfdiFile(req(pdf), "pdf")).toEqual({ outcome: "ok", body: pdf, stampUuid: null });
    for (const sample of ["%PDF-1.7\n%%EOF", pdf.toString("latin1").replace(/startxref\n\d+/, "startxref\n1")]) {
      expect(await readCfdiFile(req(Buffer.from(sample, "latin1")), "pdf")).toEqual({ outcome: "invalid_file" });
    }
    expect(await readCfdiFile(req(xml), "xml")).toMatchObject({ outcome: "ok", stampUuid });
    for (const sample of [
      xml.replace("</c:Comprobante>", ""),
      xml.replace("http://www.sat.gob.mx/TimbreFiscalDigital", "https://example.test/stamp"),
      xml.replace("<c:Complemento>", "").replace("</c:Complemento>", ""),
      xml.replace("UUID=", "NotUUID="),
      `<!DOCTYPE c:Comprobante SYSTEM "file:///example">${xml}`,
      "<Comprobante />",
    ]) {
      expect(await readCfdiFile(req(sample), "xml")).toEqual({ outcome: "invalid_file" });
    }
  });

  it("reserves a unique key before upload and trusts the finalizer's decision", async () => {
    const rpc = vi.fn().mockResolvedValueOnce({ data: "not_found", error: null })
      .mockResolvedValueOnce({ data: "file_conflict", error: null })
      .mockResolvedValueOnce({ data: "ok", error: null })
      .mockResolvedValueOnce({ data: "forbidden", error: null })
      .mockResolvedValueOnce({ data: "stored", error: null });
    const upload = vi.fn().mockResolvedValue({ error: null });
    const staff = {
      db: { rpc, storage: { from: () => ({ upload }) } },
      restaurant: { id: "tenant" }, userId: "staff",
    } as unknown as FacturasStaff;
    const file = { outcome: "ok", body: pdf, stampUuid: null } as const;

    expect(await recordCfdiFile(staff, "request", "pdf", file)).toBe("not_found");
    expect(await recordCfdiFile(staff, "request", "pdf", file)).toBe("file_conflict");
    expect(upload).not.toHaveBeenCalled();
    expect(await recordCfdiFile(staff, "request", "pdf", file)).toBe("forbidden");
    const [, args] = rpc.mock.calls[2];
    expect(args).toMatchObject({
      p_restaurant: "tenant", p_request: "request", p_actor_user: "staff", p_kind: "pdf",
      p_bytes: pdf.length, p_sha256: createHash("sha256").update(pdf).digest("hex"), p_stored: false,
    });
    expect(upload).toHaveBeenCalledWith(`tenant/request/pdf/${args.p_upload}`, pdf, { contentType: "application/pdf", upsert: false });
    expect(rpc.mock.calls[3]).toEqual(["cfdi_record_file_v1", { ...args, p_stored: true }]);
    expect(await recordCfdiFile(staff, "request", "pdf", file)).toBe("ok");
    expect(upload).toHaveBeenCalledTimes(1);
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
    for (const cell of ["=1", " +1", "\t@1", "-1", "\rtest", "＝1", "　＋1", "－1", "＠1"]) {
      expect(invoiceCsvCell(cell)).toBe(`"_ ${cell}"`);
    }
  });
});
