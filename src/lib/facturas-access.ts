export const FACTURAS_PATH = "/dashboard/facturas";
export const FACTURAS_ONLY_ROLE = "contador";

export function isFacturasOnlyRole(role: string | undefined): role is typeof FACTURAS_ONLY_ROLE {
  return role === FACTURAS_ONLY_ROLE;
}
