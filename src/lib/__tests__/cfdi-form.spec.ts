import { expect, it } from "vitest";
import { validateCfdiForm } from "@/lib/cfdi-form";

const target = { restaurantId: "00000000-0000-4000-8000-000000000001", locale: "en" } as const;
const fields = { rfc: " abc010101ab1 ", legalName: " Example Company ", fiscalCp: "01234",
  regimen: "601", uso: "G03", email: "", folio: " ORD-123 ", purchaseDate: "2024-02-29", currency: "USD", amount: "12,34" };

function validate(overrides: Record<string, string> = {}, ticketToken?: string) {
  const form = new FormData();
  for (const [key, value] of Object.entries({ ...fields, ...overrides })) form.set(key, value);
  return validateCfdiForm(form, { ...target, ticketToken });
}

it("normalizes the manual purchase and retains postal code zeros and optional email", () => {
  expect(validate()).toEqual({
    errors: {},
    body: { ...target, rfc: "ABC010101AB1", legalName: "Example Company", fiscalCp: "01234", regimen: "601",
      uso: "G03", email: "", reportStatus: true, folio: "ORD-123", purchaseDate: "2024-02-29",
      amount: 12.34, currency: "USD", source: "manual" },
  });
});

it("sends the token without client-supplied purchase data", () => {
  const { body, errors } = validate({ amount: "bad", email: " TEST@Example.com " }, "signed-ticket");
  expect(errors).toEqual({});
  expect(body).toMatchObject({ source: "ticket", ticketToken: "signed-ticket", email: "test@example.com" });
  for (const key of ["folio", "amount", "purchaseDate", "currency", "orderIds"]) expect(body).not.toHaveProperty(key);
});

it.each([
  ["rfc", "ABC010101"], ["legalName", " "], ["legalName", "A".repeat(301)],
  ["fiscalCp", "1234"], ["regimen", "602"], ["uso", "CP01"], ["email", "a@@example.com"],
  ["folio", " "], ["folio", "X".repeat(65)], ["purchaseDate", "2026-02-29"],
  ["amount", ""], ["amount", "0"], ["amount", "1e2"], ["amount", "1.234"], ["amount", "10000000.01"], ["currency", "EUR"],
])("rejects an invalid %s (%s)", (field, value) => {
  expect(Object.keys(validate({ [field]: value }).errors)).toEqual([field]);
});
