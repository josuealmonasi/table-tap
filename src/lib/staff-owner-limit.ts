/**
 * How many owners a restaurant may have, the founding owner included. The
 * staff_owner_cap trigger enforces it; the Equipo screen reads it from here
 * so it stops offering Owner at the same point the database refuses it.
 */
export const MAX_STAFF_OWNERS = 3;
