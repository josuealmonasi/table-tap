import { isUuid } from "./load-request";

/**
 * Whether this restaurant may switch Saldo on: the ids in
 * `SALDO_PILOT_RESTAURANTS`, comma separated. Server only. Unset, empty, or
 * holding anything that is not an id, it allows nobody.
 */
export function saldoPilotAllows(restaurantId: string, value = process.env.SALDO_PILOT_RESTAURANTS): boolean {
  const ids = (value ?? "").split(",").map(id => id.trim().toLowerCase());
  return ids.every(isUuid) && ids.includes(restaurantId.toLowerCase());
}
