import {
  afterRenderEffect, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, signal, viewChild
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButton } from '@angular/material/button';
import { MatDialogModule } from '@angular/material/dialog';
import { TranslateModule } from '@ngx-translate/core';
import type { AccountSecurity } from '../../../../../../../api-dto/account-security';
import { AuthService } from '../../../core/services/auth.service';
import { AuthSessionState } from '../../../core/services/auth-session-state.service';

@Component({
  selector: 'coding-box-my-account-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, MatDialogModule, MatButton, TranslateModule],
  templateUrl: './my-account-dialog.component.html',
  styleUrl: './my-account-dialog.component.scss'
})
export class MyAccountDialogComponent {
  protected readonly auth = inject(AuthService);
  protected readonly profile = inject(AuthSessionState).userProfile;

  private readonly destroyRef = inject(DestroyRef);
  protected readonly security = signal<AccountSecurity | null>(null);
  protected readonly expanded = signal(false);
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);
  protected readonly pendingSession = signal<string | null>(null);

  private readonly fallbackLink = viewChild<ElementRef<HTMLAnchorElement>>('fallbackLink');

  constructor() {
    // The fallback appears below the triggering button in a scrollable dialog.
    afterRenderEffect(() => this.fallbackLink()?.nativeElement.scrollIntoView({ block: 'nearest' }));
  }

  protected loadSecurity(): void {
    if (this.busy()) return;
    this.expanded.set(true);
    this.busy.set(true);
    this.failed.set(false);
    this.pendingSession.set(null);
    this.auth.loadAccountSecurity().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: value => {
        this.security.set(value);
        this.busy.set(false);
      },
      error: () => this.showFailure()
    });
  }

  protected removeAuthenticator(id: string): void {
    this.auth.startAccountAction(`delete_credential:${id}`);
  }

  protected endSession(id: string): void {
    if (this.busy() || this.pendingSession() !== id) return;
    this.busy.set(true);
    this.auth.endAccountSession(id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.busy.set(false);
        this.loadSecurity();
      },
      error: () => this.showFailure()
    });
  }

  private showFailure(): void {
    this.busy.set(false);
    this.failed.set(true);
    this.security.set(null);
    this.pendingSession.set(null);
  }
}
