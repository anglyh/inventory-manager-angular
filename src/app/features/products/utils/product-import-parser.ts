import { readSheet } from 'read-excel-file/browser';
import type { BulkCreateProductItem } from '../interfaces/product.interface';
import { MAX_MONEY } from '../../../shared/utils/form-validators';

export const MAX_IMPORT_ROWS = 500;
export const MAX_IMPORT_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

export interface ParsedProductRow {
  /** Número de fila 1-based en el archivo original (encabezado = 1, primer producto = 2). */
  row: number;
  name: string;
  salePrice: number | null;
  minStock: number;
  barcode: string | null;
  categoryName: string | null;
  errors: string[];
  payload: BulkCreateProductItem | null;
}

export interface ParsedProductImport {
  fileName: string;
  rows: ParsedProductRow[];
  validRows: ParsedProductRow[];
  invalidRows: ParsedProductRow[];
  truncated: boolean;
}

type ColumnKey = 'name' | 'salePrice' | 'minStock' | 'barcode' | 'categoryName';

const HEADER_ALIASES: Record<ColumnKey, string[]> = {
  name: ['nombre', 'producto', 'name', 'nombre producto', 'descripcion', 'titulo', 'articulo'],
  salePrice: [
    'precio',
    'precio venta',
    'precio de venta',
    'sale price',
    'saleprice',
    'p venta',
    'pv',
    'price',
    'precio unitario',
  ],
  minStock: ['stock minimo', 'min stock', 'minstock', 'stock min', 'minimo'],
  barcode: ['codigo barras', 'codigo de barras', 'codigo', 'barcode', 'ean', 'gtin', 'sku', 'cod barras'],
  categoryName: ['categoria', 'category', 'category name', 'categoryname', 'rubro', 'linea'],
};

/** Normaliza encabezados: minúsculas, sin tildes, separadores convertidos en un solo espacio. */
function normalizeHeader(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_\-./]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function mapColumns(headerRow: unknown[]): Partial<Record<ColumnKey, number>> {
  const mapping: Partial<Record<ColumnKey, number>> = {};
  headerRow.forEach((rawCell, index) => {
    const normalized = normalizeHeader(rawCell);
    if (!normalized) return;
    for (const [key, aliases] of Object.entries(HEADER_ALIASES) as Array<[ColumnKey, string[]]>) {
      if (mapping[key] === undefined && aliases.includes(normalized)) {
        mapping[key] = index;
        break;
      }
    }
  });
  return mapping;
}

/** Detecta si el CSV usa `,`, `;` o `\t` mirando la primera línea fuera de comillas. */
function detectCsvDelimiter(firstLine: string): string {
  const candidates = [',', ';', '\t'];
  let best = ',';
  let bestCount = -1;

  for (const delimiter of candidates) {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < firstLine.length; i++) {
      const ch = firstLine[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === delimiter && !inQuotes) count++;
    }
    if (count > bestCount) {
      bestCount = count;
      best = delimiter;
    }
  }
  return best;
}

/** Parsea texto CSV respetando comillas, comillas escapadas ("") y saltos de línea dentro de campos. */
export function parseCsvText(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = detectCsvDelimiter(firstLine);

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      currentRow.push(field);
      rows.push(currentRow);
      currentRow = [];
      field = '';
    } else if (ch === '\n') {
      currentRow.push(field);
      rows.push(currentRow);
      currentRow = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || currentRow.length > 0) {
    currentRow.push(field);
    rows.push(currentRow);
  }

  return rows;
}

/** Convierte textos de precio en español/inglés (`S/ 2,50`, `2.50`, `1,250.50`) a número. */
function parsePrice(raw: unknown): number | null {
  if (raw == null) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;

  const cleaned = String(raw)
    .trim()
    .replace(/^s\/\.?\s*/i, '')
    .replace(/\s+/g, '');
  if (!cleaned) return null;

  let normalized = cleaned;
  const hasComma = cleaned.includes(',');
  const hasDot = cleaned.includes('.');

  if (hasComma && hasDot) {
    // El último separador suele ser el decimal (ej. 1,250.50 o 1.250,50).
    normalized =
      cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned.replace(/,/g, '');
  } else if (hasComma) {
    normalized = cleaned.replace(',', '.');
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function hasAtMostTwoDecimals(value: number): boolean {
  const cents = value * 100;
  return Number.isSafeInteger(Math.round(cents)) && Math.abs(cents - Math.round(cents)) < 0.000001;
}

function parseBarcode(raw: unknown): string | null {
  if (raw == null) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return Number.isInteger(raw) ? String(raw) : String(raw).trim();
  }
  const str = String(raw).trim();
  return str || null;
}

export const DEFAULT_MIN_STOCK = 5;

function parseMinStock(raw: unknown): { value: number; valid: boolean } {
  if (raw == null || String(raw).trim() === '') return { value: DEFAULT_MIN_STOCK, valid: true };
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim().replace(',', '.'));
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) {
    return { value: DEFAULT_MIN_STOCK, valid: false };
  }
  return { value: num, valid: true };
}

function isRowEmpty(row: unknown[]): boolean {
  return row.every(cell => cell == null || String(cell).trim() === '');
}

/** Valida una matriz de filas (encabezado + datos) y construye el resumen previo a la carga. */
export function parseProductMatrix(matrix: unknown[][], fileName: string): ParsedProductImport {
  const nonEmptyHeaderIdx = matrix.findIndex(row => !isRowEmpty(row));
  if (nonEmptyHeaderIdx === -1) {
    throw new Error('El archivo está vacío.');
  }

  const headerRow = matrix[nonEmptyHeaderIdx]!;
  const cols = mapColumns(headerRow);

  if (cols.name === undefined || cols.salePrice === undefined) {
    throw new Error(
      'Faltan columnas obligatorias. Incluye al menos "nombre" y "precio_venta" (o "precio") en la primera fila.',
    );
  }

  const rows: ParsedProductRow[] = [];
  let truncated = false;

  for (let idx = nonEmptyHeaderIdx + 1; idx < matrix.length; idx++) {
    const rawRow = matrix[idx]!;
    if (isRowEmpty(rawRow)) continue;

    if (rows.length >= MAX_IMPORT_ROWS) {
      truncated = true;
      break;
    }

    const rowNumber = idx + 1;
    const errors: string[] = [];

    const name = String(rawRow[cols.name] ?? '').trim();
    if (!name) {
      errors.push('Nombre vacío');
    } else if (name.length > 50) {
      errors.push('Nombre supera 50 caracteres');
    }

    const salePrice = parsePrice(rawRow[cols.salePrice]);
    if (salePrice === null) {
      errors.push('Precio inválido');
    } else if (salePrice < 0) {
      errors.push('Precio negativo');
    } else if (salePrice > MAX_MONEY) {
      errors.push('Precio fuera de rango');
    } else if (!hasAtMostTwoDecimals(salePrice)) {
      errors.push('Precio con más de 2 decimales');
    }

    const rawMinStock = cols.minStock !== undefined ? rawRow[cols.minStock] : undefined;
    const minStockParsed = parseMinStock(rawMinStock);
    if (!minStockParsed.valid) {
      errors.push('Stock mínimo debe ser un entero desde 0');
    }

    const rawBarcode = cols.barcode !== undefined ? rawRow[cols.barcode] : undefined;
    const barcode = parseBarcode(rawBarcode);
    if (barcode && barcode.length > 50) {
      errors.push('Código de barras supera 50 caracteres');
    }

    const rawCategory = cols.categoryName !== undefined ? rawRow[cols.categoryName] : undefined;
    const categoryName = rawCategory != null ? String(rawCategory).trim() || null : null;
    if (categoryName && categoryName.length > 100) {
      errors.push('Categoría supera 100 caracteres');
    }

    const payload: BulkCreateProductItem | null =
      errors.length === 0 && salePrice !== null
        ? {
            row: rowNumber,
            name,
            salePrice: Math.round(salePrice * 100) / 100,
            minStock: minStockParsed.value,
            ...(barcode ? { barcode } : {}),
            ...(categoryName ? { categoryName } : {}),
          }
        : null;

    rows.push({
      row: rowNumber,
      name,
      salePrice,
      minStock: minStockParsed.value,
      barcode,
      categoryName,
      errors,
      payload,
    });
  }

  if (rows.length === 0) {
    throw new Error('No se encontraron filas de productos debajo del encabezado.');
  }

  return {
    fileName,
    rows,
    validRows: rows.filter(r => r.payload !== null),
    invalidRows: rows.filter(r => r.payload === null),
    truncated,
  };
}

/** Lee texto de un CSV intentando UTF-8 y usando windows-1252 como respaldo si Excel lo guardó en ANSI. */
async function readCsvFileText(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  if (utf8.includes('\uFFFD')) {
    return new TextDecoder('windows-1252').decode(buffer);
  }
  return utf8;
}

/** Parsea un archivo `.csv` o `.xlsx` adjuntado por el usuario. */
export async function parseProductImportFile(file: File): Promise<ParsedProductImport> {
  if (file.size > MAX_IMPORT_FILE_SIZE_BYTES) {
    throw new Error('El archivo supera el límite de 5 MB.');
  }

  const lower = file.name.toLowerCase();
  if (lower.endsWith('.xls')) {
    throw new Error('El formato .xls antiguo no es compatible. Guárdalo como .xlsx o .csv desde Excel.');
  }

  if (lower.endsWith('.xlsx')) {
    const sheetRows = await readSheet(file);
    return parseProductMatrix(sheetRows, file.name);
  }

  if (lower.endsWith('.csv') || file.type.includes('csv') || file.type === 'text/plain') {
    const text = await readCsvFileText(file);
    const matrix = parseCsvText(text);
    return parseProductMatrix(matrix, file.name);
  }

  throw new Error('Formato no compatible. Sube un archivo .xlsx o .csv.');
}

/** Plantilla CSV con BOM UTF-8 para abrir correctamente en Excel con tildes. */
export function buildProductImportTemplateCsv(): string {
  const lines = [
    'nombre,precio_venta,stock_minimo,codigo_barras,categoria',
    'Agua mineral 500ml,2.50,5,7501030300050,Bebidas',
    'Galletas de soda,1.50,5,,Snacks',
  ];
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export function downloadProductImportTemplate(): void {
  const blob = new Blob([buildProductImportTemplateCsv()], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'plantilla-productos.csv';
  link.click();
  URL.revokeObjectURL(url);
}
