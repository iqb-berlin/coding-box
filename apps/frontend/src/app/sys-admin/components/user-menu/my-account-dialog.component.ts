import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatDialogModule } from '@angular/material/dialog';
import { TranslateModule } from '@ngx-translate/core';
import { AuthService } from '../../../core/services/auth.service';
import { AuthSessionState } from '../../../core/services/auth-session-state.service';

@Component({
  selector: 'coding-box-my-account-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButton, TranslateModule],
  templateUrl: './my-account-dialog.component.html',
  styleUrl: './my-account-dialog.component.scss'
})
export class MyAccountDialogComponent {
  protected readonly auth = inject(AuthService);
  protected readonly profile = inject(AuthSessionState).userProfile;
}
