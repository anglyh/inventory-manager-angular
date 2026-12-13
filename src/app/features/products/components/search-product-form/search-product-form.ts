import { Component, inject, input, output, signal } from '@angular/core';
import { Router, ActivatedRoute } from '@angular/router';
import { NgIcon, provideIcons } from "@ng-icons/core"
import { tablerSearch, tablerX } from '@ng-icons/tabler-icons';
import { Button } from '@/shared/components/button/button';
import { expandUpcE, isValidGtin } from '@/features/products/utils/gtin';

@Component({
  selector: 'search-product-form',
  imports: [NgIcon, Button],
  viewProviders: [provideIcons({ tablerSearch, tablerX })],
  templateUrl: './search-product-form.html',
})
export class SearchProduct {
  private router = inject(Router);
  private activatedRoute = inject(ActivatedRoute);

  /** Cuando está activo (ADMIN), presionar Enter con un código GTIN válido dispara `barcodeEntered`. */
  barcodeScanEnabled = input(false);
  barcodeEntered = output<string>();

  searchTerm = signal(
    this.activatedRoute.snapshot.queryParamMap.get('searchTerm') || ''
  )

  onEnter(rawValue: string, inputEl: HTMLInputElement) {
    const trimmed = rawValue.trim();
    if (this.barcodeScanEnabled() && trimmed) {
      const candidate = expandUpcE(trimmed) ?? trimmed;
      if (isValidGtin(candidate)) {
        this.searchTerm.set('');
        inputEl.value = '';
        this.barcodeEntered.emit(candidate);
        return;
      }
    }
    this.search(rawValue);
  }

  search(productName: string) {
    this.router.navigate([], {
      relativeTo: this.activatedRoute,
      queryParams: { searchTerm: productName || null, page: 1 },
      queryParamsHandling: 'merge'
    });
  }
}
