import { DecimalPipe } from '@angular/common';
import { Component, computed, inject, output, signal } from '@angular/core';
import { finalize } from 'rxjs';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  tablerAlertTriangle,
  tablerCheck,
  tablerDownload,
  tablerFileSpreadsheet,
  tablerUpload,
} from '@ng-icons/tabler-icons';

import { Button } from '@/shared/components/button/button';
import { GlobalNotificationService } from '@/shared/components/global-notification/global-notification.service';
import { resolveApiError } from '@/shared/utils/api-error';
import { ProductService } from '@/features/products/services/product.service';
import { BulkCreateProductsResult } from '@/features/products/interfaces/product.interface';
import {
  downloadProductImportTemplate,
  MAX_IMPORT_ROWS,
  ParsedProductImport,
  parseProductImportFile,
} from '@/features/products/utils/product-import-parser';

/**
 * Modal de importación masiva de productos desde archivos CSV o Excel (.xlsx).
 * Flujo: seleccionar archivo -> vista previa y validación local -> confirmación y resumen por fila.
 */
@Component({
  selector: 'product-import-modal',
  imports: [DecimalPipe, Button, NgIcon],
  viewProviders: [
    provideIcons({
      tablerAlertTriangle,
      tablerCheck,
      tablerDownload,
      tablerFileSpreadsheet,
      tablerUpload,
    }),
  ],
  templateUrl: './product-import-modal.html',
})
export class ProductImportModal {
  private productService = inject(ProductService);
  private notification = inject(GlobalNotificationService);

  readonly maxRows = MAX_IMPORT_ROWS;

  /** Emitido tras importar al menos un producto para que la página recargue la tabla y categorías. */
  imported = output<void>();
  closed = output<void>();

  isDragging = signal(false);
  isParsing = signal(false);
  isUploading = signal(false);
  parseError = signal<string | null>(null);
  createMissingCategories = signal(true);
  parsed = signal<ParsedProductImport | null>(null);
  result = signal<BulkCreateProductsResult | null>(null);

  /** Filas con incidencia devueltas por el backend (omitidas por duplicado o error). */
  resultIssues = computed(() =>
    (this.result()?.results ?? []).filter(item => item.status !== 'created'),
  );

  reset() {
    this.isDragging.set(false);
    this.isParsing.set(false);
    this.isUploading.set(false);
    this.parseError.set(null);
    this.parsed.set(null);
    this.result.set(null);
  }

  downloadTemplate() {
    downloadProductImportTemplate();
  }

  onDragOver(event: DragEvent) {
    event.preventDefault();
    this.isDragging.set(true);
  }

  onDragLeave(event: DragEvent) {
    event.preventDefault();
    this.isDragging.set(false);
  }

  onDrop(event: DragEvent) {
    event.preventDefault();
    this.isDragging.set(false);
    const file = event.dataTransfer?.files?.[0];
    if (file) void this.handleFile(file);
  }

  onFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void this.handleFile(file);
  }

  private async handleFile(file: File) {
    this.parseError.set(null);
    this.parsed.set(null);
    this.result.set(null);
    this.isParsing.set(true);

    try {
      const parsed = await parseProductImportFile(file);
      this.parsed.set(parsed);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'No se pudo leer el archivo.';
      this.parseError.set(message);
    } finally {
      this.isParsing.set(false);
    }
  }

  toggleCreateCategories(event: Event) {
    this.createMissingCategories.set((event.target as HTMLInputElement).checked);
  }

  confirmImport() {
    const current = this.parsed();
    if (!current || current.validRows.length === 0 || this.isUploading()) return;

    const products = current.validRows.map(row => row.payload!);
    this.isUploading.set(true);

    this.productService
      .bulkCreateProducts({
        products,
        createMissingCategories: this.createMissingCategories(),
      })
      .pipe(finalize(() => this.isUploading.set(false)))
      .subscribe({
        next: res => {
          this.result.set(res);
          if (res.createdCount > 0) {
            this.notification.show(
              res.createdCount === 1
                ? 'Se importó 1 producto'
                : `Se importaron ${res.createdCount} productos`,
              'success',
            );
            this.imported.emit();
          } else {
            this.notification.show('No se crearon productos nuevos');
          }
        },
        error: error => {
          this.notification.show(
            resolveApiError(error, 'No se pudo completar la importación.').message,
            'error',
          );
        },
      });
  }
}
