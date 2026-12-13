import { Component, computed, inject, output, signal } from '@angular/core';
import { finalize } from 'rxjs';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  tablerAlertTriangle,
  tablerCamera,
  tablerCheck,
  tablerDownload,
  tablerFileSpreadsheet,
  tablerKey,
  tablerPhoto,
  tablerPlus,
  tablerTrash,
  tablerUpload,
} from '@ng-icons/tabler-icons';

import { Button } from '@/shared/components/button/button';
import { SegmentedControl, SegmentedOption } from '@/shared/components/segmented-control/segmented-control';
import { GlobalNotificationService } from '@/shared/components/global-notification/global-notification.service';
import { resolveApiError } from '@/shared/utils/api-error';
import { MAX_MONEY } from '@/shared/utils/form-validators';
import { ProductService } from '@/features/products/services/product.service';
import {
  BulkCreateProductItem,
  BulkCreateProductsResult,
} from '@/features/products/interfaces/product.interface';
import {
  DEFAULT_MIN_STOCK,
  downloadProductImportTemplate,
  MAX_IMPORT_ROWS,
  parseProductImportFile,
} from '@/features/products/utils/product-import-parser';
import { prepareImageForExtraction } from '@/features/products/utils/image-resize';

type ImportSource = 'photo' | 'file';

export interface EditableDraftRow {
  id: number;
  /** Número de fila (para CSV/Excel es la fila del archivo; para foto es 1..N). */
  row: number;
  name: string;
  salePriceText: string;
  minStockText: string;
  barcode: string;
  categoryName: string;
}

export interface ValidatedDraftRow extends EditableDraftRow {
  errors: string[];
  payload: BulkCreateProductItem | null;
}

const SOURCE_OPTIONS: readonly SegmentedOption<ImportSource>[] = [
  { value: 'photo', label: 'Desde foto (IA)' },
  { value: 'file', label: 'Excel / CSV' },
];

function parseEditablePrice(text: string): { value: number | null; error: string | null } {
  const cleaned = text.trim().replace(/^s\/\.?\s*/i, '').replace(/\s+/g, '');
  if (!cleaned) return { value: null, error: 'Falta precio' };
  const normalized = cleaned.includes(',') && !cleaned.includes('.') ? cleaned.replace(',', '.') : cleaned;
  const num = Number(normalized);
  if (!Number.isFinite(num)) return { value: null, error: 'Precio inválido' };
  if (num < 0) return { value: null, error: 'Precio negativo' };
  if (num > MAX_MONEY) return { value: null, error: 'Precio fuera de rango' };
  const cents = num * 100;
  if (!Number.isSafeInteger(Math.round(cents)) || Math.abs(cents - Math.round(cents)) >= 0.000001) {
    return { value: null, error: 'Máx. 2 decimales' };
  }
  return { value: Math.round(num * 100) / 100, error: null };
}

function validateDraftRow(draft: EditableDraftRow): ValidatedDraftRow {
  const errors: string[] = [];
  const name = draft.name.trim();
  if (!name) errors.push('Nombre vacío');
  else if (name.length > 50) errors.push('Máx. 50 caracteres');

  const priceParsed = parseEditablePrice(draft.salePriceText);
  if (priceParsed.error) errors.push(priceParsed.error);

  let minStock = DEFAULT_MIN_STOCK;
  const rawMin = draft.minStockText.trim();
  if (rawMin !== '') {
    const parsedMin = Number(rawMin);
    if (!Number.isFinite(parsedMin) || !Number.isInteger(parsedMin) || parsedMin < 0) {
      errors.push('Stock mín. inválido');
    } else {
      minStock = parsedMin;
    }
  }

  const barcode = draft.barcode.trim();
  if (barcode.length > 50) errors.push('Código muy largo');

  const categoryName = draft.categoryName.trim();
  if (categoryName.length > 100) errors.push('Categoría muy larga');

  const payload: BulkCreateProductItem | null =
    errors.length === 0 && priceParsed.value !== null
      ? {
          row: draft.row,
          name,
          salePrice: priceParsed.value,
          minStock,
          ...(barcode ? { barcode } : {}),
          ...(categoryName ? { categoryName } : {}),
        }
      : null;

  return { ...draft, errors, payload };
}

/**
 * Modal unificado de importación masiva de productos:
 * - Desde foto (cámara o galería -> Gemini Vision extrae el borrador).
 * - Desde Excel (.xlsx) o CSV.
 * En ambos casos muestra una tabla editable con validación en vivo antes de confirmar.
 */
@Component({
  selector: 'product-import-modal',
  imports: [Button, NgIcon, SegmentedControl],
  viewProviders: [
    provideIcons({
      tablerAlertTriangle,
      tablerCamera,
      tablerCheck,
      tablerDownload,
      tablerFileSpreadsheet,
      tablerKey,
      tablerPhoto,
      tablerPlus,
      tablerTrash,
      tablerUpload,
    }),
  ],
  templateUrl: './product-import-modal.html',
})
export class ProductImportModal {
  private productService = inject(ProductService);
  private notification = inject(GlobalNotificationService);

  readonly maxRows = MAX_IMPORT_ROWS;
  readonly sourceOptions = SOURCE_OPTIONS;
  private readonly apiKeyStorageKey = 'inventory_gemini_api_key';

  /** Emitido tras importar al menos un producto para que la página recargue la tabla y categorías. */
  imported = output<void>();
  closed = output<void>();

  sourceMode = signal<ImportSource>('photo');
  /** Clave de Gemini guardada solo en este navegador (si el servidor no tiene GEMINI_API_KEY). */
  savedApiKey = signal<string>(this.readStoredApiKey());
  apiKeyDraft = signal<string>('');
  apiKeyEditorOpen = signal<boolean>(!this.savedApiKey());
  isDragging = signal(false);
  isLoadingSource = signal(false);
  loadingMessage = signal('Procesando...');
  isUploading = signal(false);
  sourceError = signal<string | null>(null);
  createMissingCategories = signal(true);

  /** Nombre del archivo/foto cargado y metadatos del paso 2. */
  sourceLabel = signal<string | null>(null);
  photoPreviewUrl = signal<string | null>(null);
  showPhotoPreview = signal(false);
  truncated = signal(false);
  draftRows = signal<EditableDraftRow[]>([]);
  result = signal<BulkCreateProductsResult | null>(null);

  private nextRowId = 1;

  validatedRows = computed(() => this.draftRows().map(validateDraftRow));
  validRows = computed(() => this.validatedRows().filter(r => r.payload !== null));
  invalidRows = computed(() => this.validatedRows().filter(r => r.payload === null));
  hasPreview = computed(() => this.sourceLabel() !== null && !this.result());

  /** Filas con incidencia devueltas por el backend (omitidas por duplicado o error). */
  resultIssues = computed(() =>
    (this.result()?.results ?? []).filter(item => item.status !== 'created'),
  );

  reset() {
    this.isDragging.set(false);
    this.isLoadingSource.set(false);
    this.isUploading.set(false);
    this.sourceError.set(null);
    this.sourceLabel.set(null);
    this.photoPreviewUrl.set(null);
    this.showPhotoPreview.set(false);
    this.truncated.set(false);
    this.draftRows.set([]);
    this.result.set(null);
  }

  setSourceMode(mode: ImportSource) {
    this.sourceMode.set(mode);
    this.sourceError.set(null);
  }

  private readStoredApiKey(): string {
    try {
      return localStorage.getItem(this.apiKeyStorageKey)?.trim() ?? '';
    } catch {
      return '';
    }
  }

  updateApiKeyDraft(event: Event) {
    this.apiKeyDraft.set((event.target as HTMLInputElement).value);
  }

  saveLocalApiKey() {
    const cleaned = this.apiKeyDraft().trim();
    if (cleaned.length < 10) {
      this.sourceError.set('La clave de Gemini parece demasiado corta. Revísala e inténtalo de nuevo.');
      return;
    }
    try {
      localStorage.setItem(this.apiKeyStorageKey, cleaned);
    } catch {
      // Si el navegador bloquea storage, al menos se conserva en memoria durante la sesión.
    }
    this.savedApiKey.set(cleaned);
    this.apiKeyDraft.set('');
    this.apiKeyEditorOpen.set(false);
    this.sourceError.set(null);
    this.notification.show('Clave de Gemini guardada en este navegador', 'success');
  }

  clearLocalApiKey() {
    try {
      localStorage.removeItem(this.apiKeyStorageKey);
    } catch {
      // ignore
    }
    this.savedApiKey.set('');
    this.apiKeyDraft.set('');
    this.apiKeyEditorOpen.set(true);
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
    if (!file) return;
    if (this.sourceMode() === 'photo') {
      void this.handleImageFile(file);
    } else {
      void this.handleSpreadsheetFile(file);
    }
  }

  onImageSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void this.handleImageFile(file);
  }

  onSpreadsheetSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void this.handleSpreadsheetFile(file);
  }

  private async handleImageFile(file: File) {
    this.sourceError.set(null);
    this.result.set(null);
    this.isLoadingSource.set(true);
    this.loadingMessage.set('Preparando imagen...');

    try {
      const prepared = await prepareImageForExtraction(file);
      this.photoPreviewUrl.set(prepared.previewDataUrl);
      this.loadingMessage.set('Reconociendo productos con IA...');

      const localKey = this.savedApiKey().trim();
      this.productService
        .extractProductsFromImage({
          imageBase64: prepared.imageBase64,
          mimeType: prepared.mimeType,
          ...(localKey ? { apiKey: localKey } : {}),
        })
        .pipe(finalize(() => this.isLoadingSource.set(false)))
        .subscribe({
          next: extracted => {
            if (extracted.products.length === 0) {
              this.sourceError.set(
                'No se detectaron productos claros en la imagen. Intenta con una foto más nítida o iluminada.',
              );
              return;
            }

            const rows: EditableDraftRow[] = extracted.products.map((item, idx) => ({
              id: this.nextRowId++,
              row: idx + 1,
              name: item.name,
              salePriceText: item.salePrice != null ? item.salePrice.toFixed(2) : '',
              minStockText: String(item.minStock ?? DEFAULT_MIN_STOCK),
              barcode: item.barcode ?? '',
              categoryName: item.categoryName ?? '',
            }));

            this.sourceLabel.set(file.name || 'Foto capturada');
            this.truncated.set(false);
            this.showPhotoPreview.set(false);
            this.draftRows.set(rows);
          },
          error: error => {
            const message = resolveApiError(error, 'No se pudo analizar la foto. Inténtalo de nuevo.').message;
            this.sourceError.set(message);
            if (message.toLowerCase().includes('gemini') || message.toLowerCase().includes('api key')) {
              this.apiKeyEditorOpen.set(true);
            }
          },
        });
    } catch (error) {
      this.isLoadingSource.set(false);
      this.sourceError.set(error instanceof Error ? error.message : 'No se pudo procesar la imagen.');
    }
  }

  private async handleSpreadsheetFile(file: File) {
    this.sourceError.set(null);
    this.result.set(null);
    this.photoPreviewUrl.set(null);
    this.isLoadingSource.set(true);
    this.loadingMessage.set('Leyendo archivo...');

    try {
      const parsed = await parseProductImportFile(file);
      const rows: EditableDraftRow[] = parsed.rows.map(item => ({
        id: this.nextRowId++,
        row: item.row,
        name: item.name,
        salePriceText: item.salePrice != null ? String(item.salePrice) : '',
        minStockText: String(item.minStock),
        barcode: item.barcode ?? '',
        categoryName: item.categoryName ?? '',
      }));

      this.sourceLabel.set(parsed.fileName);
      this.truncated.set(parsed.truncated);
      this.draftRows.set(rows);
    } catch (error) {
      this.sourceError.set(error instanceof Error ? error.message : 'No se pudo leer el archivo.');
    } finally {
      this.isLoadingSource.set(false);
    }
  }

  updateField(
    id: number,
    field: 'name' | 'salePriceText' | 'minStockText' | 'barcode' | 'categoryName',
    event: Event,
  ) {
    const value = (event.target as HTMLInputElement).value;
    this.draftRows.update(rows =>
      rows.map(row => (row.id === id ? { ...row, [field]: value } : row)),
    );
  }

  removeRow(id: number) {
    this.draftRows.update(rows => rows.filter(row => row.id !== id));
  }

  addEmptyRow() {
    if (this.draftRows().length >= MAX_IMPORT_ROWS) return;
    const maxRow = this.draftRows().reduce((max, r) => Math.max(max, r.row), 0);
    this.draftRows.update(rows => [
      ...rows,
      {
        id: this.nextRowId++,
        row: maxRow + 1,
        name: '',
        salePriceText: '',
        minStockText: String(DEFAULT_MIN_STOCK),
        barcode: '',
        categoryName: '',
      },
    ]);
  }

  toggleCreateCategories(event: Event) {
    this.createMissingCategories.set((event.target as HTMLInputElement).checked);
  }

  confirmImport() {
    const valid = this.validRows();
    if (valid.length === 0 || this.isUploading()) return;

    const products = valid.map(row => row.payload!);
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
