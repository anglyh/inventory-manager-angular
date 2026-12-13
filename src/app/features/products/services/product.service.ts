import { inject, Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable, of, tap } from 'rxjs';
import { BarcodeLookup, BulkCreateProductsBody, BulkCreateProductsResult, ExtractProductsFromImageBody, ExtractProductsFromImageResult, Product, ProductOption, ProductSort, ProductUpsertBody, ProductWithStock } from '../interfaces/product.interface';
import { environment } from '@environments/environment';
import { Options, PaginatedResponse } from '@/shared/interfaces/pagination.interface';

const baseUrl = environment.apiUrl + '/product'

@Injectable({
  providedIn: 'root'
})
export class ProductService {
  private http = inject(HttpClient)

  /**
   * `categoryId`: ids separados por coma; "none" pide los productos sin categoría.
   * `stock: 'low'`: solo los que están en o bajo el mínimo (usado desde alertas de reportes).
   * `sort`: orden por precio, costo o stock (`price_*`, `cost_*`, `stock_*`).
   */
  getProducts(options: Options & { categoryId?: string; stock?: 'low'; sort?: ProductSort }): Observable<PaginatedResponse<ProductWithStock>> {
    const { page = 1, limit = 12, searchTerm, categoryId, stock, sort } = options;

    let params = new HttpParams()
      .set('page', page)
      .set('limit', limit)

    if (searchTerm) {
      params = params.set('searchTerm', searchTerm)
    }

    if (categoryId) {
      params = params.set('categoryId', categoryId)
    }

    if (stock) {
      params = params.set('stock', stock)
    }

    if (sort) {
      params = params.set('sort', sort)
    }

    return this.http.get<PaginatedResponse<ProductWithStock>>(`${baseUrl}`, {
      params
    })
  }

  /** Producto de la tienda con ese código o datos sugeridos de una base abierta. */
  lookupBarcode(code: string): Observable<BarcodeLookup> {
    return this.http.get<BarcodeLookup>(`${baseUrl}/barcode-lookup/${encodeURIComponent(code)}`);
  }

  getProductById(id: string): Observable<Product> {
    return this.http.get<Product>(`${baseUrl}/${id}`);
  }

  listProductOptions(): Observable<ProductOption[]> {
    return this.http.get<ProductOption[]>(`${baseUrl}/options`);
  }

  createProduct(product: ProductUpsertBody): Observable<Product> {
    return this.http.post<Product>(`${baseUrl}`, product);
  }

  bulkCreateProducts(body: BulkCreateProductsBody): Observable<BulkCreateProductsResult> {
    return this.http.post<BulkCreateProductsResult>(`${baseUrl}/bulk`, body);
  }

  extractProductsFromImage(body: ExtractProductsFromImageBody): Observable<ExtractProductsFromImageResult> {
    return this.http.post<ExtractProductsFromImageResult>(`${baseUrl}/extract-from-image`, body);
  }

  updateProduct(id: string, product: Partial<ProductUpsertBody>): Observable<Product> {
    return this.http.put<Product>(`${baseUrl}/${id}`, product);
  }

  addProductBarcode(id: string, barcode: string): Observable<ProductWithStock> {
    return this.http.post<ProductWithStock>(`${baseUrl}/${id}/barcodes`, { barcode });
  }

  deleteProduct(id: string): Observable<void> {
    return this.http.delete<void>(`${baseUrl}/${id}`);
  }

  getByName(searchTerm: string): Observable<Product[]> {
    if (!searchTerm) return of();

    return this.http.get<Product[]>(`${baseUrl}/search/by-name`, {
      params: {
        searchTerm
      }
    })
    .pipe(
      tap(res => console.log(res))
    )
  }
}
