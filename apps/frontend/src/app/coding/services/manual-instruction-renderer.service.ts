import {
  inject, Injectable, PendingTasks, signal
} from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { FormulaRenderer, renderManualInstruction } from '../utils/render-manual-instruction';

/** Shared by all rows of one code selector, including the general instruction. */
@Injectable()
export class ManualInstructionRenderer {
  private readonly sanitizer = inject(DomSanitizer);
  private readonly pendingTasks = inject(PendingTasks);
  private readonly formulaRenderer = signal<FormulaRenderer | undefined>(undefined);
  private loadingFormulas = false;
  private readonly safeHtmlCache = new Map<string, SafeHtml>();

  render(instructions: string): SafeHtml {
    const html = instructions || '';
    const renderer = this.formulaRenderer();
    const cached = this.safeHtmlCache.get(html);
    if (cached) return cached;

    const instruction = renderManualInstruction(html, renderer);
    if (instruction.needsRenderer && !this.loadingFormulas) {
      this.loadingFormulas = true;
      this.pendingTasks.run(async () => {
        try {
          const { renderToString } = await import('katex');
          this.safeHtmlCache.clear();
          this.formulaRenderer.set(renderToString);
        } catch {
          // Keep the sanitized text fallback. A later instruction can retry.
        } finally {
          this.loadingFormulas = false;
        }
      });
    }
    const trustedHtml = this.sanitizer.bypassSecurityTrustHtml(instruction.html);
    this.safeHtmlCache.set(html, trustedHtml);
    return trustedHtml;
  }
}
