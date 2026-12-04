import { describe, expect, it } from "vitest";
import { teamsByRestaurant, toggledRow, usersWithoutRestaurant } from "@/lib/admin-teams";

const users = [
  { user_id: "a", restaurant_id: "r1" },
  { user_id: "admin" },
  { user_id: "b", restaurant_id: "r2" },
  { user_id: "c", restaurant_id: "r1" },
  { user_id: "lost", restaurant_id: "gone" },
];

describe("the admin console's restaurant teams", () => {
  it("groups each restaurant's logins under it, in order", () => {
    const teams = teamsByRestaurant(users);
    expect(teams.get("r1")?.map(u => u.user_id)).toEqual(["a", "c"]);
    expect(teams.get("r2")?.map(u => u.user_id)).toEqual(["b"]);
  });

  it("lists below only logins no restaurant row shows, so none disappears", () => {
    expect(usersWithoutRestaurant(users, new Set(["r1", "r2"])).map(u => u.user_id)).toEqual(["admin", "lost"]);
  });

  it("opens one row at a time and closes the open one on a second click", () => {
    expect(toggledRow(null, "r1")).toBe("r1");
    expect(toggledRow("r1", "r2")).toBe("r2");
    expect(toggledRow("r2", "r2")).toBeNull();
  });
});
