import { components } from 'src/app/api/generated/schema';

export interface Product {
  id:           string;
  name:         string;
  barcode:      string | null;
  barcodes?:    string[];
  salePrice:    string;
  unitCostAvg:  string;
  stock:        number;
  minStock:     number;
  isActive:     boolean;
  categoryId:   null;
  createdAt:    string;
  categoryName: null;
}

/**
 * Cuerpo de POST/PUT: el backend valida `salePrice` con Zod como número.
 */
export interface ProductUpsertBody {
  id?: string;
  name: string;
  salePrice: number;
  minStock: number;
  categoryId: string | null;
  barcode?: string | null;
  barcodes?: string[];
}

/**
 * Campos que devuelve GET /product/options (solo productos activos) para
 * seleccionar o vender productos.
 */
export type ProductOption = components['schemas']['ProductOption'];

export interface ProductWithStock extends Product {
  stock: number;
}




/**
 * GET /product/barcode-lookup/{code}: producto de la tienda con ese código o datos sugeridos
 * de una base abierta (Open Food Facts y afines).
 */
export type BarcodeLookup = components['schemas']['BarcodeLookup'];
export type BarcodeSuggestion = NonNullable<BarcodeLookup['suggestion']>;

/** Comprueba si un producto coincide con un código de barras (principal o cualquiera adicional). */
export function hasProductBarcode(
  product: { barcode?: string | null; barcodes?: readonly string[] },
  code: string,
): boolean {
  if (!code) return false;
  if (product.barcode === code) return true;
  return Boolean(product.barcodes?.includes(code));
}

/** Comprueba si algún código del producto contiene el texto de búsqueda (para filtros parciales). */
export function includesProductBarcode(
  product: { barcode?: string | null; barcodes?: readonly string[] },
  queryLower: string,
): boolean {
  if (!queryLower) return false;
  if ((product.barcode ?? '').toLowerCase().includes(queryLower)) return true;
  return Boolean(product.barcodes?.some(code => code.toLowerCase().includes(queryLower)));
}
export type ProductSort =
  | 'price_asc'
  | 'price_desc'
  | 'cost_asc'
  | 'cost_desc'
  | 'stock_asc'
  | 'stock_desc';

/** Cuerpo y respuesta de POST /product/bulk (importación masiva desde CSV/Excel). */
export type BulkCreateProductsBody = components['schemas']['BulkCreateProducts'];
export type BulkCreateProductItem = BulkCreateProductsBody['products'][number];
export type BulkCreateProductsResult = components['schemas']['BulkCreateProductsResult'];
export type BulkCreateProductResultItem = BulkCreateProductsResult['results'][number];

/** Cuerpo y respuesta de POST /product/extract-from-image (visión IA con Gemini). */
export type ExtractProductsFromImageBody = components['schemas']['ExtractProductsFromImage'];
export type ExtractProductsFromImageResult = components['schemas']['ExtractProductsFromImageResult'];
export type ExtractedProductDraft = ExtractProductsFromImageResult['products'][number];
