import { ChangeDetectionStrategy, Component } from '@angular/core';

@Component({
  selector: 'coding-box-page-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="heading">
      <ng-content select="[pageTitle]" />
      <ng-content select="[pageDescription]" />
    </div>
    <ng-content />
  `,
  styleUrl: './page-header.component.scss'
})
export class PageHeaderComponent {}
