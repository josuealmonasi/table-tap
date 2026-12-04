/** A login's restaurant, as far as grouping logins under restaurants goes. */
interface WithRestaurant {
  restaurant_id?: string;
}

/** Each restaurant's logins, in the order they were given. */
export function teamsByRestaurant<T extends WithRestaurant>(users: T[]): Map<string, T[]> {
  const teams = new Map<string, T[]>();
  for (const user of users) {
    if (!user.restaurant_id) continue;
    teams.set(user.restaurant_id, [...(teams.get(user.restaurant_id) ?? []), user]);
  }
  return teams;
}

/**
 * Logins listed under no restaurant row: platform admins, unaffiliated
 * sign-ups, and any login whose restaurant is not in the list, so no login
 * ever disappears from the console.
 */
export function usersWithoutRestaurant<T extends WithRestaurant>(users: T[], restaurantIds: Set<string>): T[] {
  return users.filter(user => !user.restaurant_id || !restaurantIds.has(user.restaurant_id));
}

/** The row to open after a click: the clicked one, or none when it was already open. */
export function toggledRow(open: string | null, clicked: string): string | null {
  return open === clicked ? null : clicked;
}
