import { ProductSort, ProductWithStock } from '@/features/products/interfaces/product.interface';
import { Component, input, output } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { tablerArrowDown, tablerArrowsSort, tablerArrowUp, tablerDots } from '@ng-icons/tabler-icons';
import { Button } from '@/shared/components/button/button';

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
  /** Orden activo por precio (`price_asc` | `price_desc` | null). */
  sort = input<ProductSort | null>(null);

  readonly skeletonRows = [0, 1, 2, 3, 4, 5] as const;

  edit = output<ProductWithStock>();
  remove = output<ProductWithStock>();
  sortChange = output<ProductSort | null>();

  /** Alterna orden por precio: normal -> menor a mayor -> mayor a menor -> normal. */
  togglePriceSort() {
    const current = this.sort();
    const next: ProductSort | null =
      current === null ? 'price_asc' : current === 'price_asc' ? 'price_desc' : null;
    this.sortChange.emit(next);
  }

  priceAriaSort(): 'ascending' | 'descending' | 'none' {
    if (this.sort() === 'price_asc') return 'ascending';
    if (this.sort() === 'price_desc') return 'descending';
    return 'none';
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
