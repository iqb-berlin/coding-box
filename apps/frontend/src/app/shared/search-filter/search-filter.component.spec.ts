import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateModule } from '@ngx-translate/core';
import { SearchFilterComponent } from './search-filter.component';

describe('SearchFilterComponent', () => {
  let component: SearchFilterComponent;
  let fixture: ComponentFixture<SearchFilterComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        SearchFilterComponent,
        TranslateModule.forRoot()
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(SearchFilterComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('title', 'test search');
    fixture.detectChanges();
  });

  it('associates the validation message with the field only while invalid', async () => {
    fixture.componentRef.setInput('invalid', true);
    fixture.detectChanges();
    await fixture.whenStable();
    const host: HTMLElement = fixture.nativeElement;
    const field = host.querySelector('input')!;
    const error = host.querySelector('mat-error')!;
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-describedby')?.split(' ')).toContain(error.id);
    fixture.componentRef.setInput('invalid', false);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(host.querySelector('mat-error')).toBeNull();
    expect(field.getAttribute('aria-invalid')).not.toBe('true');
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
