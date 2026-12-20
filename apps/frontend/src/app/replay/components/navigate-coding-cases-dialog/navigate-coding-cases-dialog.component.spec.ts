import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { GermanTranslationsTestingModule } from '../../../../testing/german-translations';
import { NavigateCodingCasesDialogComponent } from './navigate-coding-cases-dialog.component';

describe('NavigateCodingCasesDialogComponent', () => {
  async function setup(count: number) {
    const units = Array.from({ length: count }, (_, id) => ({
      id, name: 'U', testPerson: String(id), variableId: 'V', bookletId: 1, alias: null
    }));
    const codingService = {
      isUnitCoded: (unit: { id: number }) => unit.id % 2 === 1,
      generateCompositeKey: (person: string) => person,
      selectedCodes: new Map(units.map(unit => [unit.testPerson, { id: unit.id }])),
      getNotes: (person: string) => `Note ${person}`
    };
    const close = jest.fn();
    TestBed.configureTestingModule({
      imports: [GermanTranslationsTestingModule, NavigateCodingCasesDialogComponent],
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: { unitsData: { units }, codingService } },
        { provide: MatDialogRef, useValue: { close } }
      ]
    });
    const fixture = TestBed.createComponent(NavigateCodingCasesDialogComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const rows = () => Array.from(root.querySelectorAll('tbody tr'));
    const click = async (selector: string) => {
      root.querySelector<HTMLElement>(selector)!.click();
      await fixture.whenStable();
    };
    return {
      close, units, root, rows, click
    };
  }

  it('paginates only coded cases and preserves the original unit, code, comment and position', async () => {
    const {
      close, units, rows, click
    } = await setup(102);
    expect(rows()).toHaveLength(50);
    await click('.mat-mdc-paginator-navigation-next');
    expect(rows()).toHaveLength(1);
    expect(Array.from(rows()[0].querySelectorAll('td'), cell => cell.textContent?.trim()))
      .toEqual(['102', 'U_V', '101', '101', '-', 'Note 101']);
    await click('tbody td');
    expect(close).toHaveBeenCalledWith(units[101]);
  });

  it('exposes a named button for each coded case and opens the corresponding unit once', async () => {
    const { close, units, root } = await setup(4);
    const buttons = root.querySelectorAll('tbody button');
    expect(buttons).toHaveLength(2);
    expect(buttons[1].getAttribute('aria-label')).toBe('U_V an Position 4 öffnen');
    buttons[1].click();
    expect(close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith(units[3]);
  });

  it('sorts the entire selection and resets pagination', async () => {
    const { rows, click } = await setup(202);
    await click('.mat-mdc-paginator-navigation-last');
    expect(rows()).toHaveLength(1);
    await click('th.mat-column-position');
    expect(rows()[0].querySelector('td')?.textContent?.trim()).toBe('2');
    await click('th.mat-column-position');
    expect(rows()[0].querySelector('td')?.textContent?.trim()).toBe('202');
  });

  it.each([0, 100])('hides paging controls for %i cases with at most one page of codes', async count => {
    const { root, rows } = await setup(count);
    expect(rows()).toHaveLength(count / 2);
    expect(root.querySelector('mat-paginator')).toBeNull();
    expect(!!root.querySelector('.no-units-message')).toBe(count === 0);
  });
});
