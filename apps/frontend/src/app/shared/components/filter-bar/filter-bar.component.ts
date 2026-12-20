import { ChangeDetectionStrategy, Component, input } from '@angular/core';

@Component({
  selector: 'coding-box-filter-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'search', '[attr.aria-label]': 'label()' },
  template: `
    <ng-content />
    <ng-content select="[filterActions]" />
  `,
  styleUrl: './filter-bar.component.scss'
})
export class FilterBarComponent {
  readonly label = input.required<string>();
}
