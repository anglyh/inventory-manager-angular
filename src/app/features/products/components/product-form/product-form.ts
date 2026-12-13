import { ProductService } from '@/features/products/services/product.service';
import { Component, ElementRef, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { AbstractControl, FormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { BarcodeLookup, BarcodeSuggestion, ProductOption, ProductUpsertBody, ProductWithStock } from '@/features/products/interfaces/product.interface';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { finalize, of } from 'rxjs';

import { Button } from 'src/app/shared/components/button/button';
import { OptionSelector } from '@/shared/components/option-selector/option-selector';
import { GlobalNotificationService } from 'src/app/shared/components/global-notification/global-notification.service';
import { CategoryService } from '@/features/categories/services/category.service';
import { CategorySelector } from '@/features/categories/components/category-selector/category-selector';
import { extractApiError } from '@/api/extract-api-error';
import { mapApiError } from '@/api/error-mapper';
import { resolveApiError } from '@/shared/utils/api-error';
import { MAX_MONEY, moneyValidator, trimmedRequired } from '@/shared/utils/form-validators';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { tablerPlus, tablerScan, tablerX } from '@ng-icons/tabler-icons';
import { BarcodeScanner } from '@/features/products/components/barcode-scanner/barcode-scanner';
import { isValidGtin } from '@/features/products/utils/gtin';

const integerValidator = (control: AbstractControl): ValidationErrors | null => {
  const value = control.value;
  if (value === null || value === '') return null;
  return typeof value === 'number' && Number.isInteger(value) ? null : { integer: true };
};

const SOURCE_LABEL: Record<BarcodeSuggestion['source'], string> = {
  OPEN_FOOD_FACTS: 'Open Food Facts',
  OPEN_PRODUCTS_FACTS: 'Open Products Facts',
  OPEN_BEAUTY_FACTS: 'Open Beauty Facts',
};

@Component({
  selector: 'product-form',
  imports: [ReactiveFormsModule, Button, CategorySelector, OptionSelector, NgIcon, BarcodeScanner],
  viewProviders: [provideIcons({ tablerPlus, tablerScan, tablerX })],
  templateUrl: './product-form.html',
})
export class ProductForm {
  private fb = inject(FormBuilder)
  private productService = inject(ProductService)
  private categoryService = inject(CategoryService)
  private globalNotification = inject(GlobalNotificationService)

  isSubmitting = signal(false)

  categoriesResource = rxResource({
    params: () => ({}),
    stream: () => this.categoryService.list(),
  })
  categories = computed(() => this.categoriesResource.value() ?? []);

  creatingCategory = signal(false)
  categoryError = signal<string | null>(null)

  onSuccess = output();
  onCancel = output();

  productInitialData = input<Partial<ProductWithStock> | null>(null)
  /** Indica si el modal contenedor está abierto para mover el foco al campo más útil. */
  isOpen = input(false)
  /** Resultado de una búsqueda por código hecha antes de abrir el formulario (escaneo desde la página). */
  initialLookup = input<BarcodeLookup | null>(null)
  /** Se pidió editar el producto que ya tiene el código buscado. */
  editExisting = output<string>()
  productForm = this.fb.group({
    name: ['', [trimmedRequired, Validators.maxLength(50)]],
    barcode: ['', [Validators.maxLength(50)]],
    salePrice: [1, [Validators.required, Validators.min(0.01), Validators.max(MAX_MONEY), moneyValidator]],
    minStock: [5, [Validators.required, Validators.min(0), integerValidator]],
    categoryId: [null as string | null],
  })

  categoryId = toSignal(this.productForm.controls.categoryId.valueChanges, {
    initialValue: this.productForm.controls.categoryId.value,
  })

  // --- Código de barras: escáner, lector de mano (dígitos + Enter), códigos múltiples y datos sugeridos ---
  private barcodeInput = viewChild<ElementRef<HTMLInputElement>>('barcodeInput')
  private nameInput = viewChild<ElementRef<HTMLInputElement>>('nameInput')
  private salePriceInput = viewChild<ElementRef<HTMLInputElement>>('salePriceInput')
  scannerOpen = signal(false)
  lookingUp = signal(false)
  barcodeError = signal<string | null>(null)
  /** Códigos de barras ya agregados como etiquetas (chips) al producto. */
  savedBarcodes = signal<string[]>([])
  /** Panel para asociar un código nuevo a un producto ya existente (ej. empaque navideño). */
  linkPanelOpen = signal(false)
  linkTargetProduct = signal<ProductOption | null>(null)
  linkingBarcode = signal(false)
  private lookup = signal<BarcodeLookup | null>(null)
  private barcodeValue = toSignal(this.productForm.controls.barcode.valueChanges, {
    initialValue: this.productForm.controls.barcode.value,
  })
  currentBarcode = computed(() => (this.barcodeValue() ?? '').trim())

  /** Solo carga la lista de productos si el usuario abre "Asociar a un producto existente". */
  linkableProductsResource = rxResource({
    params: () => (this.linkPanelOpen() ? true : undefined),
    stream: ({ params }) => (params ? this.productService.listProductOptions() : of([] as ProductOption[])),
  })
  linkableProducts = computed(() => this.linkableProductsResource.value() ?? [])

  /** Muestra la opción de asociar a un producto existente solo al crear con un código libre. */
  canLinkToExisting = computed(() =>
    !this.productInitialData()?.id
    && Boolean(this.currentBarcode())
    && !this.existingProduct()
    && !this.barcodeError(),
  )

  /** Agrega el código del input a la lista de etiquetas y deja el campo listo para otro código. */
  addCurrentBarcodeToList() {
    const code = this.currentBarcode();
    if (!code) return;
    if (code.length > 50) {
      this.barcodeError.set('Máximo 50 caracteres.');
      return;
    }
    this.barcodeError.set(null);
    if (!this.savedBarcodes().includes(code)) {
      this.savedBarcodes.update(list => [...list, code]);
    }
    this.productForm.controls.barcode.setValue('');
    this.focusBarcode();
  }

  removeSavedBarcode(code: string) {
    this.savedBarcodes.update(list => list.filter(item => item !== code));
  }

  linkBarcodeToSelectedProduct() {
    const code = this.currentBarcode();
    const target = this.linkTargetProduct();
    if (!code || !target || this.linkingBarcode()) return;

    this.linkingBarcode.set(true);
    this.productService
      .addProductBarcode(target.id, code)
      .pipe(finalize(() => this.linkingBarcode.set(false)))
      .subscribe({
        next: () => {
          this.globalNotification.show(`Código asociado a «${target.name}»`, 'success');
          this.onSuccess.emit();
        },
        error: error => {
          this.globalNotification.show(
            resolveApiError(error, 'No se pudo asociar el código de barras.').message,
            'error',
          );
        },
      });
  }

  /** Solo vale mientras el campo conserva el código buscado. */
  visibleLookup = computed(() => {
    const lookup = this.lookup()
    return lookup && lookup.code === (this.barcodeValue() ?? '').trim() ? lookup : null
  })
  suggestion = computed(() => this.visibleLookup()?.suggestion ?? null)
  sourceLabel = computed(() => {
    const source = this.suggestion()?.source
    return source ? SOURCE_LABEL[source] : ''
  })
  /** Otro producto de la tienda ya usa el código (el que se edita no cuenta). */
  existingProduct = computed(() => {
    const existing = this.visibleLookup()?.existingProduct
    return existing && existing.id !== this.productInitialData()?.id ? existing : null
  })
  notFound = computed(() => {
    const lookup = this.visibleLookup()
    return Boolean(lookup && !lookup.existingProduct && !lookup.suggestion)
  })

  /** Lector de mano: escribe los dígitos y Enter. El Enter busca el código en vez de guardar. */
  onBarcodeEnter(event: Event) {
    event.preventDefault()
    this.lookupBarcode()
  }

  onScanned(code: string) {
    this.productForm.controls.barcode.setValue(code)
    this.lookupBarcode()
  }

  focusBarcode() {
    this.barcodeInput()?.nativeElement.focus()
  }

  /**
   * Coloca el cursor en el campo más útil según el contexto:
   * - Edición: Nombre.
   * - Nuevo con sugerencia ya completada: Precio de venta (seleccionado para escribir directo).
   * - Nuevo con código pero sin sugerencia: Nombre.
   * - Nuevo vacío: Código de barras.
   */
  private focusSmartField() {
    setTimeout(() => {
      if (this.productInitialData()?.id) {
        this.nameInput()?.nativeElement.focus()
        return
      }
      const hasBarcode = Boolean((this.productForm.controls.barcode.value ?? '').trim())
      const hasName = Boolean((this.productForm.controls.name.value ?? '').trim())
      if (hasBarcode && hasName) {
        const priceEl = this.salePriceInput()?.nativeElement
        priceEl?.focus()
        priceEl?.select()
      } else if (hasBarcode) {
        this.nameInput()?.nativeElement.focus()
      } else {
        this.barcodeInput()?.nativeElement.focus()
      }
    }, 0)
  }

  focusEffect = effect(() => {
    if (!this.isOpen()) return
    // Leer initialData e initialLookup para re-enfocar cuando se cambia de producto/escaneo.
    this.productInitialData()
    this.initialLookup()
    untracked(() => this.focusSmartField())
  })

  lookupBarcode() {
    const code = (this.productForm.controls.barcode.value ?? '').trim()
    this.barcodeError.set(null)
    if (!code || this.lookingUp()) return
    if (!isValidGtin(code)) {
      this.barcodeError.set('Este código no es válido. Revisa los dígitos.')
      return
    }

    this.lookingUp.set(true)
    this.productService
      .lookupBarcode(code)
      .pipe(finalize(() => this.lookingUp.set(false)))
      .subscribe({
        next: lookup => {
          this.lookup.set(lookup)
          this.applySuggestion(lookup)
          if (!lookup.existingProduct) {
            this.focusSmartField()
          }
        },
        error: error => {
          this.globalNotification.show(resolveApiError(error, 'No se pudo buscar el código.').message, 'error')
        },
      })
  }

  /** Completa solo los campos vacíos: nunca pisa lo que la persona ya escribió. */
  private applySuggestion(lookup: BarcodeLookup | null) {
    if (!lookup) return
    const { name, barcode } = this.productForm.controls
    if (!(barcode.value ?? '').trim()) barcode.setValue(lookup.code)
    if (lookup.suggestion && !(name.value ?? '').trim()) name.setValue(lookup.suggestion.name)
  }

  setCategory(id: string | null) {
    this.productForm.controls.categoryId.setValue(id)
  }

  createCategory(name: string) {
    this.creatingCategory.set(true)
    this.categoryError.set(null)

    this.categoryService
      .create({ name })
      .pipe(finalize(() => this.creatingCategory.set(false)))
      .subscribe({
        next: category => {
          // Se agrega a la lista local: recargar todas las categorías no aporta nada.
          this.categoriesResource.update(list =>
            [...(list ?? []), category].sort((a, b) => a.name.localeCompare(b.name))
          )
          this.setCategory(category.id)
          this.globalNotification.show('Categoría creada', 'success')
        },
        error: error => {
          const apiError = extractApiError(error)
          const mapped = mapApiError(apiError)
          const message = mapped.fields ? Object.values(mapped.fields).join(' · ') : mapped.toast
          this.categoryError.set(message || apiError.message || 'No se pudo crear la categoría.')
        },
      })
  }

  formEffect = effect(() => {
    const initial = this.productInitialData();
    const salePrice = initial?.salePrice;
    const rawCategoryId = initial?.categoryId;
    const categoryId =
      rawCategoryId == null || String(rawCategoryId).trim() === '' ? null : String(rawCategoryId);

    // En edición: todos los códigos existentes aparecen como chips y el input queda libre para agregar otro.
    // En creación: si vino un código escaneado, queda en el input para buscar sugerencias o asociarlo.
    const isEdit = Boolean(initial?.id);
    const existingList = initial?.barcodes?.length
      ? initial.barcodes
      : initial?.barcode
        ? [initial.barcode]
        : [];

    this.productForm.reset({
      name: initial?.name ?? '',
      barcode: isEdit ? '' : (existingList[0] ?? ''),
      salePrice: salePrice != null ? Number(salePrice) : 1,
      minStock: initial?.minStock ?? 5,
      categoryId
    })

    const lookup = this.initialLookup()
    untracked(() => {
      this.savedBarcodes.set(isEdit ? existingList : existingList.slice(1))
      this.linkPanelOpen.set(false)
      this.linkTargetProduct.set(null)
      this.barcodeError.set(null)
      this.categoryError.set(null)
      this.lookup.set(lookup)
      this.applySuggestion(lookup)
    })
  })

  onSubmit() {
    if (this.productForm.invalid) {
      this.productForm.markAllAsTouched()
      return
    }

    const { name, barcode, salePrice, minStock, categoryId } = this.productForm.value
    if (name == null || salePrice == null || minStock == null) return
    if (Number(salePrice) <= 0) return

    const cleanedInputBarcode = (barcode ?? '').trim();
    const allBarcodes = [...new Set([
      ...this.savedBarcodes(),
      ...(cleanedInputBarcode ? [cleanedInputBarcode] : []),
    ])];

    const id = this.productInitialData()?.id
    const isEdit = Boolean(id)

    const payload: ProductUpsertBody = {
      name: name.trim(),
      salePrice: Number(salePrice),
      minStock: Number(minStock),
      categoryId: categoryId ?? null,
      barcodes: allBarcodes,
      ...(isEdit ? { barcode: allBarcodes[0] ?? null } : allBarcodes[0] ? { barcode: allBarcodes[0] } : {}),
    }

    const request$ = id
      ? this.productService.updateProduct(id, payload)
      : this.productService.createProduct(payload)

    this.isSubmitting.set(true)

    request$
      .pipe(finalize(() => this.isSubmitting.set(false)))
      .subscribe({
        next: () => {
          this.globalNotification.show(
            isEdit ? 'Producto actualizado' : 'Producto creado',
            'success',
          )
          this.onSuccess.emit()
        },
        error: error => {
          const fallback = isEdit ? 'No se pudo actualizar el producto' : 'No se pudo crear el producto';
          this.globalNotification.show(resolveApiError(error, fallback).message, 'error')
        },
      })
  }
}
