import {
  afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, input, linkedSignal, model, signal
} from '@angular/core';

@Component({
  selector: 'coding-box-split-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.resizing]': 'drag() !== null',
    '[style.--split-panel-width.px]': 'panelWidth()'
  },
  templateUrl: './split-view.component.html',
  styleUrl: './split-view.component.scss'
})
export class SplitViewComponent {
  readonly label = input.required<string>();
  readonly panelId = input.required<string>();
  readonly showPanel = input(true);
  readonly width = model(350);
  readonly minWidth = input(250);
  private readonly availableWidth = signal(0);
  protected readonly maxWidth = computed(() => Math.max(this.minWidth(), Math.floor(this.availableWidth() * 0.6)));
  readonly panelWidth = computed(() => this.clamp(this.width()));
  // Removing the separator during a drag can prevent lostpointercapture from reaching it.
  protected readonly drag = linkedSignal<boolean, { id: number; x: number; initial: number } | null>({
    source: this.showPanel,
    computation: () => null
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const measure = () => this.availableWidth.set(host.clientWidth || window.innerWidth);
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(host);
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  private clamp(width: number): number {
    return Math.max(this.minWidth(), Math.min(this.maxWidth(), width));
  }

  protected start(event: PointerEvent): void {
    if (event.button !== 0 || this.drag()) return;
    // Keep keyboard focus in the current workflow. Tab still focuses the separator.
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    this.drag.set({ id: event.pointerId, x: event.clientX, initial: this.panelWidth() });
  }

  protected move(event: PointerEvent): void {
    const start = this.drag();
    if (start && start.id === event.pointerId) {
      this.width.set(this.clamp(start.initial + start.x - event.clientX));
    }
  }

  protected stop(event: PointerEvent): void {
    if (this.drag()?.id === event.pointerId) this.drag.set(null);
  }

  protected resize(event: KeyboardEvent): void {
    const step = event.shiftKey ? 50 : 10;
    let next: number;
    switch (event.key) {
      case 'ArrowLeft': next = this.panelWidth() + step; break;
      case 'ArrowRight': next = this.panelWidth() - step; break;
      case 'Home': next = this.minWidth(); break;
      case 'End': next = this.maxWidth(); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.width.set(this.clamp(next));
  }
}
