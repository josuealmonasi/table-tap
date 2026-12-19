import { expect, it } from "vitest";
import { messagesFor, translate } from "@/lib/i18n";

it("confirms the address and explains when scheduled reports can start in both languages", () => {
  const vars = { restaurant: "Bistro" };
  expect(translate(messagesFor("en"), "stockEmail.confirmDone", vars)).toMatch(
    /address is confirmed.*Bistro.*if the schedule is on.*once it’s turned on/i,
  );
  expect(translate(messagesFor("es"), "stockEmail.confirmDone", vars)).toMatch(
    /correo quedó confirmado.*Bistro.*si la programación está activada.*cuando se active/i,
  );
});
