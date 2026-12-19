import { CdkTrapFocus } from '@angular/cdk/a11y';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { TranslateModule } from '@ngx-translate/core';
import { CoderTrainingComponent } from '../coder-training/coder-training.component';
import { ManualCodingTrainingFacade } from './manual-coding-training.facade';

@Component({
  selector: 'coding-box-manual-coding-training-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CdkTrapFocus, TranslateModule, MatButton, CoderTrainingComponent],
  templateUrl: './manual-coding-training-editor.component.html',
  styleUrl: './manual-coding-training-editor.component.scss'
})
export class ManualCodingTrainingEditorComponent {
  protected readonly training = inject(ManualCodingTrainingFacade);
}
