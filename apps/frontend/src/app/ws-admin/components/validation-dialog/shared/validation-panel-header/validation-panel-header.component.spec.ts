import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { GermanTranslationsTestingModule } from '../../../../../../testing/german-translations';
import { ValidationPanelHeaderComponent } from './validation-panel-header.component';

describe('ValidationPanelHeaderComponent', () => {
  let fixture: ComponentFixture<ValidationPanelHeaderComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [GermanTranslationsTestingModule,
        MatExpansionModule,
        MatIconModule,
        MatProgressSpinnerModule,
        ValidationPanelHeaderComponent
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(ValidationPanelHeaderComponent);
  });

  it('should display the title', () => {
    fixture.componentRef.setInput('title', 'Test Title');
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.title-text')?.textContent).toContain('Test Title');
  });

  it('should display error count when status is failed', () => {
    fixture.componentRef.setInput('status', 'failed');
    fixture.componentRef.setInput('errorCount', 5);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.validation-badge')?.textContent).toContain('5');
  });

  it.each([
    ['success', 'check_circle'],
    ['failed', 'error'],
    ['running', 'hourglass_empty']
  ])('shows the %s status icon', (status, icon) => {
    fixture.componentRef.setInput('status', status);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('mat-icon')?.textContent).toContain(icon);
  });
});
