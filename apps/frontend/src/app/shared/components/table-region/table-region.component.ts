import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, inject, input, signal
} from '@angular/core';

@Component({
  selector: 'coding-box-table-region',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'region',
    '[attr.aria-label]': 'label()',
    '[attr.tabindex]': 'scrollable() ? 0 : null'
  },
  template: '<ng-content />',
  styles: [`
    :host {
      display: block;
      min-width: 0;
      max-width: 100%;
      overflow: auto;
    }
    :host:focus-visible {
      outline: 2px solid var(--ui-focus);
      outline-offset: -2px;
    }
  `]
})
export class TableRegionComponent {
  readonly label = input.required<string>();
  protected readonly scrollable = signal(false);

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const update = () => this.scrollable.set(
        host.scrollWidth > host.clientWidth || host.scrollHeight > host.clientHeight
      );
      update();
      if (typeof ResizeObserver === 'undefined') return;
      const resize = new ResizeObserver(update);
      const observeChildren = () => {
        resize.disconnect();
        resize.observe(host);
        Array.from(host.children).forEach(child => resize.observe(child));
      };
      observeChildren();
      const children = new MutationObserver(observeChildren);
      children.observe(host, { childList: true });
      destroyRef.onDestroy(() => {
        children.disconnect();
        resize.disconnect();
      });
    });
  }
}
