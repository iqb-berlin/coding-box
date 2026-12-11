import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject, of } from 'rxjs';
import { MatDialog } from '@angular/material/dialog';
import { GermanTranslationsTestingModule } from '../../../../testing/german-translations';
import type { AccountSecurity } from '../../../../../../../api-dto/account-security';
import { AuthService } from '../../../core/services/auth.service';
import { MyAccountDialogComponent } from './my-account-dialog.component';

describe('MyAccountDialogComponent', () => {
  it('loads on demand, prevents repeated requests and leaves non-removable devices read-only', async () => {
    const result = new Subject<AccountSecurity>();
    const auth = { loadAccountSecurity: jest.fn().mockReturnValue(result), endAccountSession: jest.fn().mockReturnValue(of(undefined)) };
    TestBed.configureTestingModule({
      imports: [MyAccountDialogComponent, GermanTranslationsTestingModule],
      providers: [{ provide: AuthService, useValue: auth }]
    });
    const dialog = TestBed.inject(MatDialog).open(MyAccountDialogComponent);
    const el = document.querySelector('mat-dialog-container')!;
    const button = () => Array.from(el.querySelectorAll('button')).find(b => /Geräte und Sitzungen/.test(b.textContent));
    await TestBed.inject(ApplicationRef).whenStable();
    expect(auth.loadAccountSecurity).not.toHaveBeenCalled();
    button()!.click();
    button()!.click();
    expect(auth.loadAccountSecurity).toHaveBeenCalledTimes(1);
    result.next({ authenticators: [{ id: 'readonly', name: 'Dienstgerät', removable: false }], sessions: [] });
    await TestBed.inject(ApplicationRef).whenStable();
    expect(el.textContent).toContain('Dienstgerät');
    expect(el.textContent).not.toContain('Gerät entfernen');
    dialog.close();
  });
});
