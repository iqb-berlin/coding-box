import {
  Component, DestroyRef, inject, signal, ChangeDetectionStrategy, OnInit
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslateModule } from '@ngx-translate/core';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { FormlyDurationComponent } from '@iqb/metadata-components';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  // ProfileFormComponent reads duration values through closest('iqb-formly-duration').
  selector: 'iqb-formly-duration',
  standalone: true,
  imports: [TranslateModule, MatFormFieldModule, MatInputModule],
  template: `
    <div class="duration-input-group">
      <mat-form-field>
        <input type="number" matInput [attr.aria-label]="'metadata-duration.minutes' | translate"
          [disabled]="props.readonly ?? false" [min]="minMinutes"
          [attr.max]="maxMinutes > 0 ? maxMinutes : null"
          [value]="minutes()" (focus)="editing.set(true)" (input)="setMinutes($event)"
          (blur)="normalizeDuration()" />
      </mat-form-field>
      <span>:</span>
      <mat-form-field>
        <input type="number" matInput [attr.aria-label]="'metadata-duration.seconds' | translate"
          [disabled]="props.readonly ?? false" [min]="minSeconds"
          [attr.max]="maxSeconds > 0 ? maxSeconds : null"
          [value]="seconds()" (focus)="editing.set(true)" (input)="setSeconds($event)"
          (blur)="normalizeDuration()" />
      </mat-form-field>
    </div>
  `,
  styles: [`
    .duration-input-group { display: inline-flex; align-items: baseline; gap: var(--space-sm); }
    mat-form-field { width: 88px; }
  `]
})
export class MetadataDurationComponent extends FormlyDurationComponent implements OnInit {
  private readonly destroyRef = inject(DestroyRef);

  protected readonly minutes = signal('');
  protected readonly seconds = signal('');
  protected readonly editing = signal(false);

  override ngOnInit(): void {
    super.ngOnInit();
    this.syncInputValues();
    this.formControl.valueChanges.pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        if (!this.editing()) this.syncInputValues();
      });
  }

  protected setMinutes(event: Event): void {
    this.minutes.set((event.target as HTMLInputElement).value);
  }

  protected setSeconds(event: Event): void {
    this.seconds.set((event.target as HTMLInputElement).value);
  }

  private syncInputValues(): void {
    this.minutes.set(this.duration.minutes);
    this.seconds.set(this.duration.seconds);
  }

  // Normalize after editing, keeping library model echoes from moving the caret.
  protected normalizeDuration(): void {
    this.editing.set(false);
    this.duration = { minutes: this.minutes(), seconds: this.seconds() };
    super.durationChange();
    this.syncInputValues();
  }
}
