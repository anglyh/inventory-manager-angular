import { ProductSort, ProductWithStock } from '@/features/products/interfaces/product.interface';
import { Component, input, output } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { tablerArrowDown, tablerArrowsSort, tablerArrowUp, tablerDots } from '@ng-icons/tabler-icons';
import { Button } from '@/shared/components/button/button';

export type SortColumn = 'price' | 'cost' | 'stock';

interface StockStatus {
  label: string;
  class: string;
}

@Component({
  selector: 'product-table',
  imports: [DecimalPipe, NgIcon, Button],
  viewProviders: [provideIcons({ tablerArrowDown, tablerArrowsSort, tablerArrowUp, tablerDots })],
  templateUrl: './product-table.html',
})
export class ProductTable {
  products = input.required<ProductWithStock[]>();
  loading = input(false);
  /** Muestra la columna de acciones (solo ADMIN edita productos). */
  editable = input(true);
  /** Orden activo por precio, costo o stock (null = por nombre). */
  sort = input<ProductSort | null>(null);

  readonly skeletonRows = [0, 1, 2, 3, 4, 5] as const;

  edit = output<ProductWithStock>();
  remove = output<ProductWithStock>();
  sortChange = output<ProductSort | null>();

  /** Alterna orden de una columna: normal -> menor a mayor -> mayor a menor -> normal. */
  toggleSort(column: SortColumn) {
    const asc: ProductSort = `${column}_asc`;
    const desc: ProductSort = `${column}_desc`;
    const current = this.sort();
    const next: ProductSort | null =
      current === asc ? desc : current === desc ? null : asc;
    this.sortChange.emit(next);
  }

  sortDirection(column: SortColumn): 'asc' | 'desc' | null {
    const current = this.sort();
    if (current === `${column}_asc`) return 'asc';
    if (current === `${column}_desc`) return 'desc';
    return null;
  }

  ariaSortFor(column: SortColumn): 'ascending' | 'descending' | 'none' {
    const dir = this.sortDirection(column);
    return dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none';
  }

  statusOf(product: ProductWithStock): StockStatus {
    if (!product.isActive) return { label: 'Inactivo', class: 'bg-base-200 text-neutral' };
    if (product.stock <= 0) return { label: 'Sin stock', class: 'bg-error-soft text-error' };
    if (product.stock < product.minStock) return { label: 'Reponer', class: 'bg-warning-soft text-warning' };
    return { label: 'En stock', class: 'bg-success-soft text-success' };
  }

  /** Los dropdown de daisyUI se cierran al perder el foco: tras elegir, se suelta. */
  blurActive() {
    (document.activeElement as HTMLElement | null)?.blur();
  }
}
