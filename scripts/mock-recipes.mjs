// ============================================================================
// Recipes for the rest of the demo menu, so Costs can show a margin for every
// dish the presentation opens (feed-demo). Quantities are what a kitchen
// actually plates. Sopa del día and Pay de manzana stay without one on purpose:
// "sales with no recipe" is part of the tour. Pack prices are on the menu's own scale, so a price scale
// (DEMO_PRICE_SCALE) moves both together and food cost stays near 25–35%.
// ============================================================================

const M = "Mercado Central", B = "Carnicería Ruiz", F = "Pescadería del Pacífico", D = "Lácteos del Valle",
  P = "Abarrotes Mayoreo", L = "Bebidas La Cava";

// name, unit, pack size (g/ml/pza), pack price, supplier
export const MORE_INGREDIENTS = [
  ["Muslo de pollo", "g", 1000, 6, B], ["Panza de cerdo", "g", 1000, 7.5, B], ["Corte rib eye", "g", 1000, 26, B],
  ["Tocino en tiras", "g", 1000, 11, B], ["Filete de salmón", "g", 1000, 22, F], ["Pescado blanco", "g", 1000, 12, F],
  ["Calamar", "g", 1000, 10, F], ["Huevo", "pza", 30, 4.5, D], ["Mantequilla", "g", 1000, 9, D],
  ["Queso mozzarella", "g", 1000, 9.5, D], ["Queso parmesano", "g", 1000, 22, D], ["Crema para batir", "ml", 1000, 4, D],
  ["Queso mascarpone", "g", 500, 6, D], ["Queso crema", "g", 1000, 8, D], ["Crema ácida a granel", "g", 1000, 4, D],
  ["Arroz", "g", 5000, 7, P], ["Fideos para ramen", "g", 1000, 3.2, P], ["Fideos de arroz", "g", 1000, 2.8, P],
  ["Espagueti", "g", 1000, 2, P], ["Harina", "g", 5000, 4, P], ["Panko", "g", 1000, 3.5, P],
  ["Tortilla de maíz", "pza", 30, 1.5, P], ["Totopos", "g", 1000, 4, P], ["Pan de masa madre", "pza", 12, 4.8, P],
  ["Masa para pizza", "pza", 10, 6, P], ["Pasta de curry", "g", 1000, 9, P], ["Caldo de cerdo", "ml", 1000, 2.2, P],
  ["Caldo de verduras", "ml", 1000, 1.2, P], ["Aceite para freír", "ml", 1000, 2.4, P], ["Chocolate", "g", 1000, 12, P],
  ["Matcha en polvo", "g", 100, 6, P], ["Harina de arroz", "g", 1000, 3, P], ["Manzana", "pza", 20, 4, M],
  ["Vaina de soya", "g", 1000, 4.5, M], ["Jitomate", "g", 1000, 1.6, M], ["Cebolla", "g", 1000, 1, M],
  ["Lechuga", "g", 1000, 2.2, M], ["Verduras mixtas", "g", 1000, 2.6, M], ["Albahaca", "g", 100, 1.5, M],
  ["Ajo", "g", 1000, 4, M], ["Cebollín", "g", 1000, 3, M], ["Aguacate Hass", "pza", 10, 6, M],
  ["Chile jalapeño", "g", 1000, 2.5, M], ["Champiñón", "g", 1000, 5, M], ["Col", "g", 1000, 1, M],
  ["Pepinillo", "g", 1000, 3, M], ["Kimchi a granel", "g", 1000, 6, M], ["Cacahuate", "g", 1000, 5, M],
  ["Botella de cerveza artesanal", "pza", 24, 30, L], ["Vino tinto", "ml", 750, 7, L], ["Botella de agua mineral", "pza", 24, 14, L],
  ["Aceite de trufa (botella)", "ml", 250, 9, L], ["Salsa picante", "ml", 1000, 3, P],
];

// product name → [ingredient, quantity]
export const MORE_RECIPES = {
  "Edamames": [["Vaina de soya", 150]],
  "Rollos primavera": [["Verduras mixtas", 120], ["Harina", 40], ["Aceite para freír", 30]],
  "Gyozas": [["Panza de cerdo", 90], ["Harina", 60], ["Col", 40], ["Ajo", 5]],
  "Bruschetta": [["Pan de masa madre", 1], ["Jitomate", 120], ["Albahaca", 3], ["Ajo", 4]],
  "Pan de ajo": [["Pan de masa madre", 1], ["Mantequilla", 25], ["Ajo", 8]],
  "Alitas de pollo": [["Muslo de pollo", 300], ["Salsa picante", 40], ["Aceite para freír", 40]],
  "Nachos con todo": [["Totopos", 150], ["Queso cheddar", 60], ["Chile jalapeño", 20], ["Crema ácida a granel", 40]],
  "Calamares fritos": [["Calamar", 180], ["Harina", 40], ["Aceite para freír", 40]],
  "Pizza margarita": [["Masa para pizza", 1], ["Queso mozzarella", 150], ["Jitomate", 100], ["Albahaca", 3]],
  "Ramen tonkotsu": [["Fideos para ramen", 150], ["Panza de cerdo", 120], ["Caldo de cerdo", 400], ["Huevo", 1], ["Cebollín", 10]],
  "Pad thai": [["Fideos de arroz", 150], ["Muslo de pollo", 120], ["Huevo", 1], ["Cacahuate", 20], ["Cebollín", 10]],
  "Salmón a la parrilla": [["Filete de salmón", 200], ["Verduras mixtas", 150], ["Mantequilla", 15]],
  "Rib eye": [["Corte rib eye", 300], ["Papa", 200], ["Mantequilla", 20]],
  "Curry de pollo": [["Muslo de pollo", 180], ["Pasta de curry", 40], ["Crema para batir", 80], ["Arroz", 150]],
  "Pescado con papas": [["Pescado blanco", 200], ["Papa", 250], ["Harina", 50], ["Aceite para freír", 60]],
  "Espagueti a la carbonara": [["Espagueti", 140], ["Tocino en tiras", 70], ["Huevo", 2], ["Queso parmesano", 25]],
  "Tacos de res": [["Carne molida de res", 150], ["Tortilla de maíz", 3], ["Cebolla", 40], ["Aguacate Hass", 0.5]],
  "Bowl vegetariano": [["Arroz", 150], ["Verduras mixtas", 200], ["Aguacate Hass", 0.5], ["Vaina de soya", 50]],
  "Curry katsu": [["Panza de cerdo", 160], ["Panko", 40], ["Pasta de curry", 40], ["Arroz", 150], ["Aceite para freír", 40]],
  "Aros de cebolla": [["Cebolla", 200], ["Harina", 50], ["Aceite para freír", 40]],
  "Ensalada verde": [["Lechuga", 100], ["Jitomate", 60]],
  "Puré de papa": [["Papa", 250], ["Mantequilla", 25], ["Crema para batir", 40]],
  "Arroz al vapor": [["Arroz", 180]],
  "Col cremosa": [["Col", 150], ["Crema ácida a granel", 30]],
  "Pay de queso": [["Queso crema", 120], ["Huevo", 1], ["Azúcar", 30], ["Harina", 30]],
  "Volcán de chocolate": [["Chocolate", 70], ["Mantequilla", 40], ["Huevo", 2], ["Azúcar", 30]],
  "Tiramisú de matcha": [["Queso mascarpone", 100], ["Matcha en polvo", 4], ["Crema para batir", 50], ["Azúcar", 25]],
  "Helado mochi": [["Harina de arroz", 60], ["Crema para batir", 80], ["Azúcar", 25]],
  "Cerveza artesanal": [["Botella de cerveza artesanal", 1]],
  "Vino tinto de la casa": [["Vino tinto", 150]],
  "Agua mineral": [["Botella de agua mineral", 1]],
  // Extras.
  "Tocino": [["Tocino en tiras", 40]],
  "Aguacate": [["Aguacate Hass", 0.5]],
  "Huevo estrellado": [["Huevo", 1], ["Aceite para freír", 10]],
  "Salsa extra": [["Salsa picante", 30]],
  "Champiñones salteados": [["Champiñón", 60], ["Mantequilla", 10]],
  "Jalapeños": [["Chile jalapeño", 30]],
  "Cebolla caramelizada": [["Cebolla", 80], ["Mantequilla", 10]],
  "Pepinillos": [["Pepinillo", 40]],
  "Crema batida": [["Crema para batir", 40], ["Azúcar", 5]],
  "Aceite de trufa": [["Aceite de trufa (botella)", 5]],
  "Kimchi": [["Kimchi a granel", 60]],
  "Guacamole": [["Aguacate Hass", 1], ["Cebolla", 20], ["Jitomate", 30]],
  "Crema ácida": [["Crema ácida a granel", 40]],
};
