import { expect, it } from "vitest";
import { stockConfirmationMail, stockEmailMail } from "../mail";
import { projectStock } from "../projection";

it("localizes and escapes both inventory sections in HTML and supplies a plain-text alternative", () => {
  const stock = {
    products: projectStock([{ name: "<salsa>", unit: "pza", onHand: 2, usedLast14Days: 14 }], "2026-12-04"),
    ingredients: projectStock([{ name: "<chile>", unit: "g", onHand: 20, usedLast14Days: 0 }], "2026-12-04"),
  };
  const options = { restaurant: "<Bistro>", stop: "https://example.test/?t=1&a=2", oneClick: "https://example.test/api/stop?t=1" };
  const es = stockEmailMail(stock, { ...options, locale: "es" });
  expect(es.subject).toBe("Inventario bajo · <Bistro>");
  expect(es.html).toContain("&lt;Bistro&gt;");
  expect(es.html).toContain("&lt;salsa&gt;");
  expect(es.html).toContain("&lt;chile&gt;");
  expect(es.html).toContain("&amp;a=2");
  expect(es.text).toContain("Productos");
  expect(es.text).toContain("Ingredientes");
  expect(es.text).toContain("Compra antes del 5 de diciembre de 2026");
  expect(es.text).toContain("Sin consumo reciente");
  const en = stockEmailMail(stock, { ...options, locale: "en" });
  expect(en.subject).toBe("Low inventory · <Bistro>");
  expect(en.text).toContain("No recent use");
  expect(stockConfirmationMail("<Bistro>", options.stop, "en").html).toContain("&lt;Bistro&gt;");
});
