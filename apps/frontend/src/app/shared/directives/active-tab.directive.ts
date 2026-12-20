import {
  afterNextRender, Directive, ElementRef, inject, Injector
} from '@angular/core';
import { MatTabNav } from '@angular/material/tabs';

@Directive({
  selector: 'nav[mat-tab-nav-bar][codingBoxActiveTab]',
  host: { '(window:resize)': 'keepActiveTabVisible()' }
})
export class ActiveTabDirective {
  private readonly nav = inject(MatTabNav);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);

  protected keepActiveTabVisible(): void {
    // The pagination arrows only take up space after Material renders the narrower bar.
    this.nav.updatePagination();
    afterNextRender(() => {
      const active = this.element.querySelector<HTMLElement>('.active-link');
      if (!active) return;

      const viewport = this.element.querySelector<HTMLElement>('.mat-mdc-tab-link-container');
      const width = viewport?.clientWidth || this.element.clientWidth;
      this.nav.scrollDistance = active.offsetLeft - (width - active.offsetWidth) / 2;
      this.nav.updatePagination();
    }, { injector: this.injector });
  }
}
