import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TranslateModule } from '@ngx-translate/core';
import { RouterTestingModule } from '@angular/router/testing';
import { By } from '@angular/platform-browser';
import { MatTabNav, MatTabsModule } from '@angular/material/tabs';
import { AdminComponent } from './admin.component';

describe('AdminComponent', () => {
  let component: AdminComponent;
  let fixture: ComponentFixture<AdminComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        MatTabsModule,
        RouterTestingModule,
        TranslateModule.forRoot()
      ]
    }).compileComponents();
    fixture = TestBed.createComponent(AdminComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('uses the post-pagination viewport when centering the active system tab', () => {
    const nav = fixture.debugElement.query(By.directive(MatTabNav));
    const scroll = jest.spyOn(nav.injector.get(MatTabNav), 'scrollDistance', 'set');
    const active = nav.nativeElement.querySelectorAll('a')[3];
    active.classList.add('active-link');
    Object.defineProperties(active, {
      offsetLeft: { value: 420 },
      offsetWidth: { value: 120 }
    });
    const viewport = nav.nativeElement.querySelector('.mat-mdc-tab-link-container');
    Object.defineProperty(viewport, 'clientWidth', { value: 240 });
    window.dispatchEvent(new Event('resize'));
    fixture.detectChanges();

    expect(scroll).toHaveBeenCalledWith(360);
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
