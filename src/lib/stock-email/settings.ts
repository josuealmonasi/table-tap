export interface StockEmailSettings {
  enabled: boolean;
  products?: boolean;
  ingredients?: boolean;
  scope?: "low" | "all";
  hour?: number;
  days?: number[];
}

export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;
const KEYS = new Set(["enabled", "products", "ingredients", "scope", "hour", "days"]);

export function stockEmailSections(settings: StockEmailSettings, productsAllowed: boolean, ingredientsAllowed: boolean) {
  return {
    products: (settings.products ?? true) && productsAllowed,
    ingredients: (settings.ingredients ?? true) && ingredientsAllowed,
  };
}

function integerIn(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
}

export function parseStockEmail(value: unknown): StockEmailSettings | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { enabled, products, ingredients, scope, hour, days } = value as Record<string, unknown>;
  if (!Object.hasOwn(value, "enabled") || typeof enabled !== "boolean") return null;
  if (Object.keys(value).some(key => !KEYS.has(key))) return null;
  if ("products" in value && typeof products !== "boolean") return null;
  if ("ingredients" in value && typeof ingredients !== "boolean") return null;
  if ("scope" in value && scope !== "low" && scope !== "all") return null;
  if ("hour" in value && !integerIn(hour, 23)) return null;
  if ("days" in value && (!Array.isArray(days) || days.length < 1 || days.length > 7 ||
      !Array.from(days).every(day => integerIn(day, 6)))) return null;
  return value as StockEmailSettings;
}

export function withDefaults(settings: StockEmailSettings): Required<StockEmailSettings> {
  return {
    enabled: settings.enabled,
    products: settings.products ?? true,
    ingredients: settings.ingredients ?? true,
    scope: settings.scope ?? "low",
    hour: settings.hour ?? 7,
    days: settings.days ?? [...WEEKDAYS],
  };
}
