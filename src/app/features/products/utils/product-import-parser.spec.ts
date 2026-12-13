import { describe, expect, it } from 'vitest';
import {
  buildProductImportTemplateCsv,
  parseCsvText,
  parseProductMatrix,
} from './product-import-parser';

describe('product-import-parser', () => {
  it('parses semicolon-delimited Spanish CSV with comma decimals and currency prefix', () => {
    const csv = '\uFEFFNombre;Precio de venta;Stock mínimo;Código de barras;Categoría\r\n'
      + 'Agua mineral 500ml;S/ 2,50;10;7501030300050;Bebidas\r\n'
      + 'Galletas de soda;1,25;;;Snacks\r\n';

    const matrix = parseCsvText(csv);
    const parsed = parseProductMatrix(matrix, 'productos.csv');

    expect(parsed.validRows).toHaveLength(2);
    expect(parsed.invalidRows).toHaveLength(0);
    expect(parsed.validRows[0]?.payload).toEqual({
      row: 2,
      name: 'Agua mineral 500ml',
      salePrice: 2.5,
      minStock: 10,
      barcode: '7501030300050',
      categoryName: 'Bebidas',
    });
    expect(parsed.validRows[1]?.payload).toEqual({
      row: 3,
      name: 'Galletas de soda',
      salePrice: 1.25,
      minStock: 5,
      categoryName: 'Snacks',
    });
  });

  it('flags invalid rows without discarding valid ones', () => {
    const matrix = [
      ['nombre', 'precio', 'stock_minimo'],
      ['Producto válido', 4.5, 5],
      ['', 3.0, 2],
      ['Precio malo', 'abc', 2],
      ['Tres decimales', 1.234, 0],
    ];

    const parsed = parseProductMatrix(matrix, 'lista.xlsx');

    expect(parsed.validRows).toHaveLength(1);
    expect(parsed.invalidRows).toHaveLength(3);
    expect(parsed.invalidRows.map(r => r.row)).toEqual([3, 4, 5]);
  });

  it('generates a parseable template CSV', () => {
    const matrix = parseCsvText(buildProductImportTemplateCsv());
    const parsed = parseProductMatrix(matrix, 'plantilla-productos.csv');

    expect(parsed.validRows).toHaveLength(2);
    expect(parsed.invalidRows).toHaveLength(0);
  });
});
