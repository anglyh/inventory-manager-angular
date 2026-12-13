import { finalize, map } from 'rxjs';
import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { NgIcon, provideIcons } from "@ng-icons/core";
import { tablerArrowsSort, tablerChevronDown, tablerPlus, tablerScan, tablerUpload, tablerX } from '@ng-icons/tabler-icons';
import { AuthService } from '@/auth/services/auth.service';

import { CategoryMultiselectFilter, NO_CATEGORY } from '@/features/categories/components/category-multiselect-filter/category-multiselect-filter';
import { CategoryService } from '@/features/categories/services/category.service';
import { Category } from '@/features/categories/interfaces/category.interface';
import { ProductForm } from "@/features/products/components/product-form/product-form";
import { ProductImportModal } from '@/features/products/components/product-import-modal/product-import-modal';
import { ProductTable } from '@/features/products/components/product-table/product-table';
import { DeleteConfirmDialog } from '@/features/rooms/components/delete-confirm-dialog/delete-confirm-dialog';
import { BarcodeLookup, ProductSort, ProductWithStock } from '@/features/products/interfaces/product.interface';
import { BarcodeScanner } from '@/features/products/components/barcode-scanner/barcode-scanner';
import { expandUpcE, isValidGtin } from '@/features/products/utils/gtin';
import { GlobalNotificationService } from '@/shared/components/global-notification/global-notification.service';
import { resolveApiError } from '@/shared/utils/api-error';
import { ProductService } from '@/features/products/services/product.service';
import { SearchProduct } from "@/features/products/components/search-product-form/search-product-form";
import { Modal } from "@/shared/components/modal/modal";
import { Button } from '@/shared/components/button/button';
import { Pagination } from "@/shared/components/pagination/pagination";
import { PaginationService } from '@/shared/components/pagination/pagination.service';
import { ModuleTabs } from '@/shared/components/module-tabs/module-tabs';
import { PRODUCTS_TABS } from '@/admin-dashboard/module-tabs';

@Component({
  selector: 'app-products-page',
  imports: [ProductTable, Pagination, ProductForm, ProductImportModal, DeleteConfirmDialog, Modal, SearchProduct, NgIcon, CategoryMultiselectFilter, ModuleTabs, Button, BarcodeScanner],
  viewProviders: [provideIcons({ tablerArrowsSort, tablerChevronDown, tablerPlus, tablerScan, tablerUpload, tablerX })],
  host: {
    '(window:keydown)': 'onWindowKeydown($event)',
  },
  templateUrl: './products-page.html',
})
export class ProductsPage {
  readonly isAdmin = inject(AuthService).isAdmin;
  readonly moduleTabs = PRODUCTS_TABS;
  private productService = inject(ProductService)
  private categoryService = inject(CategoryService)
  paginationService = inject(PaginationService)
  activatedRoute = inject(ActivatedRoute)
  private router = inject(Router)
  private notification = inject(GlobalNotificationService)

  isModalOpen = signal(false);
  isImportModalOpen = signal(false);
  importModal = viewChild(ProductImportModal);
  deleteOpen = signal(false);
  deleteTarget = signal<ProductWithStock | null>(null);
  deleting = signal(false);
  deleteError = signal<string | null>(null);
  /** Búsqueda por código que abre el formulario (escaneo); el formulario completa los campos vacíos. */
  initialLookup = signal<BarcodeLookup | null>(null);
  scannerOpen = signal(false);
  lookingUp = signal(false);
  private scanBuffer = '';
  private lastScanKeyAt = 0;

  /**
   * Detecta un lector de mano (pistola USB/Bluetooth) en la página sin abrir el modal antes:
   * acumula dígitos que llegan en ráfaga rápida y, al recibir Enter con un GTIN válido, lo busca.
   */
  onWindowKeydown(event: KeyboardEvent) {
    if (!this.isAdmin() || this.lookingUp() || this.isModalOpen() || this.isImportModalOpen() || this.scannerOpen() || this.deleteOpen()) {
      this.scanBuffer = '';
      return;
    }

    const target = event.target as HTMLElement | null;
    if (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)) {
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) return;

    const now = Date.now();
    if (event.key === 'Enter') {
      if (this.scanBuffer.length >= 8 && now - this.lastScanKeyAt <= 150) {
        const candidate = expandUpcE(this.scanBuffer) ?? this.scanBuffer;
        if (isValidGtin(candidate)) {
          event.preventDefault();
          this.scanBuffer = '';
          this.onScanned(candidate);
          return;
        }
      }
      this.scanBuffer = '';
      return;
    }

    if (/^\d$/.test(event.key)) {
      if (now - this.lastScanKeyAt > 120) this.scanBuffer = '';
      this.scanBuffer += event.key;
      this.lastScanKeyAt = now;
    } else if (event.key !== 'Shift') {
      this.scanBuffer = '';
    }
  }

  searchTerm = toSignal(
    this.activatedRoute.queryParamMap.pipe(
      map(params => params.get('searchTerm') ?? '')
    ),
    { initialValue: '' }
  )

  /** Query param `categoryId`: ids separados por coma; "none" = sin categoría. */
  private categoryParam = toSignal(
    this.activatedRoute.queryParamMap.pipe(
      map(params => params.get('categoryId') ?? '')
    ),
    { initialValue: '' }
  )

  /** Query param `stock=low`: solo productos por reponer (stock en o bajo el mínimo). */
  lowStockOnly = toSignal(
    this.activatedRoute.queryParamMap.pipe(
      map(params => params.get('stock') === 'low')
    ),
    { initialValue: this.activatedRoute.snapshot.queryParamMap.get('stock') === 'low' }
  )

  /** Query param `sort`: orden por precio, costo o stock (null = nombre A–Z). */
  productSort = toSignal(
    this.activatedRoute.queryParamMap.pipe(
      map(params => parseProductSort(params.get('sort')))
    ),
    { initialValue: parseProductSort(this.activatedRoute.snapshot.queryParamMap.get('sort')) }
  )

  readonly sortOptions: ReadonlyArray<{ value: ProductSort | null; label: string }> = [
    { value: null, label: 'Nombre (A–Z)' },
    { value: 'price_asc', label: 'Precio: menor a mayor' },
    { value: 'price_desc', label: 'Precio: mayor a menor' },
    { value: 'cost_asc', label: 'Costo: menor a mayor' },
    { value: 'cost_desc', label: 'Costo: mayor a menor' },
    { value: 'stock_asc', label: 'Stock: menor a mayor' },
    { value: 'stock_desc', label: 'Stock: mayor a menor' },
  ];

  activeSortLabel = computed(() => {
    const current = this.productSort();
    return this.sortOptions.find(opt => opt.value === current)?.label ?? 'Ordenar';
  });

  /** Ids válidos del URL: lo que no es UUID ni "none" se ignora (el API lo rechazaría). */
  selectedCategoryIds = computed(() => [...new Set(
    this.categoryParam().split(',').map(id => id.trim()).filter(id => id === NO_CATEGORY || UUID.test(id))
  )])

  categoriesResource = rxResource({
    params: () => ({}),
    stream: () => this.categoryService.list(),
  })
  categories = computed(() => this.categoriesResource.value() ?? ([] as Category[]))

  readonly pageSizes = [10, 20, 30, 40, 50];
  productsPerPage = signal(10);
  selectedProduct = signal<Partial<ProductWithStock>>({
    name: '',
    salePrice: '',
    minStock: 5,
    categoryId: null
  });
  // productModal = viewChild<Modal>('productModal');

  openModal(product: Partial<ProductWithStock>, lookup: BarcodeLookup | null = null) {
    this.selectedProduct.set(product);
    this.initialLookup.set(lookup);
    this.isModalOpen.set(true)
  }

  /** Escaneo: si el código ya es de un producto se edita ese; si no, se abre uno nuevo con lo sugerido. */
  onScanned(code: string) {
    this.lookingUp.set(true);
    this.productService
      .lookupBarcode(code)
      .pipe(finalize(() => this.lookingUp.set(false)))
      .subscribe({
        next: lookup => {
          if (lookup.existingProduct) {
            this.notification.show(`Ya tienes «${lookup.existingProduct.name}» con ese código`);
            this.editProduct(lookup.existingProduct.id);
          } else {
            this.openModal({ barcode: lookup.code }, lookup);
          }
        },
        error: error => this.notification.show(resolveApiError(error, 'No se pudo buscar el código.').message, 'error'),
      });
  }

  /** Abre la edición de un producto que no está en la página actual de la tabla. */
  editProduct(id: string) {
    this.productService.getProductById(id).subscribe({
      next: product => this.openModal(product),
      error: error => this.notification.show(resolveApiError(error, 'No se pudo abrir el producto.').message, 'error'),
    });
  }

  openNewProduct() {
    this.openModal({})
  }

  /** Cambiar cuántos se ven mueve los índices: se vuelve a la primera página. */
  changePageSize(size: number) {
    this.productsPerPage.set(size);
    this.router.navigate([], {
      relativeTo: this.activatedRoute,
      queryParams: { page: 1 },
      queryParamsHandling: 'merge',
    });
  }

  /** Los dropdown de daisyUI se cierran al perder el foco: tras elegir, se suelta. */
  blurActive() {
    (document.activeElement as HTMLElement | null)?.blur();
  }

  closeModal() {
    this.isModalOpen.set(false)
  }

  openImportModal() {
    this.importModal()?.reset();
    this.isImportModalOpen.set(true);
  }

  closeImportModal() {
    this.isImportModalOpen.set(false);
  }

  reloadCatalog() {
    this.productResource.reload();
    this.categoriesResource.reload();
  }

  askDelete(product: ProductWithStock) {
    this.deleteTarget.set(product);
    this.deleteError.set(null);
    this.deleteOpen.set(true);
  }

  deleteHint(product: ProductWithStock | null): string {
    if (product && product.stock > 0) {
      return `Aún tiene ${product.stock} ${product.stock === 1 ? 'unidad' : 'unidades'} en stock. Si ya tuvo movimientos se desactivará para conservar el historial.`;
    }
    return 'Si no tiene movimientos se borrará definitivamente; si ya tuvo ventas o compras se desactivará para conservar el historial.';
  }

  confirmDelete() {
    const product = this.deleteTarget();
    if (!product || this.deleting()) return;
    this.deleting.set(true);
    this.deleteError.set(null);

    this.productService
      .deleteProduct(product.id)
      .pipe(finalize(() => this.deleting.set(false)))
      .subscribe({
        next: () => {
          this.deleteOpen.set(false);
          this.notification.show(`Producto «${product.name}» eliminado`, 'success');
          const itemsOnPage = this.productResource.value()?.data.length ?? 0;
          const currentPage = this.paginationService.currentPage();
          if (itemsOnPage <= 1 && currentPage > 1) {
            void this.router.navigate([], {
              relativeTo: this.activatedRoute,
              queryParams: { page: currentPage - 1 },
              queryParamsHandling: 'merge',
            });
          } else {
            this.productResource.reload();
          }
        },
        error: error => {
          const resolved = resolveApiError(error, 'No se pudo eliminar el producto.');
          if (resolved.redirect) void this.router.navigate([resolved.redirect]);
          else this.deleteError.set(resolved.message);
        },
      });
  }

  onCategoryChange(ids: string[]) {
    this.router.navigate([], {
      relativeTo: this.activatedRoute,
      queryParams: { categoryId: ids.length ? ids.join(',') : null, page: 1 },
      queryParamsHandling: 'merge',
    });
  }

  setLowStockOnly(lowStock: boolean) {
    this.router.navigate([], {
      relativeTo: this.activatedRoute,
      queryParams: { stock: lowStock ? 'low' : null, page: 1 },
      queryParamsHandling: 'merge',
    });
  }

  setProductSort(sort: ProductSort | null) {
    this.router.navigate([], {
      relativeTo: this.activatedRoute,
      queryParams: { sort: sort ?? null, page: 1 },
      queryParamsHandling: 'merge',
    });
  }

  productResource = rxResource({
    params: () => ({
      page: this.paginationService.currentPage(),
      limit: this.productsPerPage(),
      searchTerm: this.searchTerm(),
      categoryId: this.selectedCategoryIds().join(','),
      lowStock: this.lowStockOnly(),
      sort: this.productSort(),
    }),
    stream: ({ params }) => {
      return this.productService.getProducts({
        page: params.page,
        limit: params.limit,
        searchTerm: params.searchTerm,
        categoryId: params.categoryId || undefined,
        stock: params.lowStock ? 'low' : undefined,
        sort: params.sort ?? undefined,
      })
    }
  })
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VALID_SORTS = new Set<ProductSort>([
  'price_asc',
  'price_desc',
  'cost_asc',
  'cost_desc',
  'stock_asc',
  'stock_desc',
]);

function parseProductSort(value: string | null): ProductSort | null {
  return value && VALID_SORTS.has(value as ProductSort) ? (value as ProductSort) : null;
}
