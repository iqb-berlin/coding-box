import { ChangeDetectionStrategy, Component } from '@angular/core';

@Component({
  selector: 'coding-box-workspace-actions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'group' },
  template: `
    <div class="primary-actions"><ng-content select="[primaryAction]" /></div>
    <div class="tool-group"><ng-content select="[listAction]" /></div>
    <div class="tool-group"><ng-content select="[detailAction]" /></div>
    <ng-content />
  `,
  styleUrl: './workspace-actions.component.scss'
})
export class WorkspaceActionsComponent {}
