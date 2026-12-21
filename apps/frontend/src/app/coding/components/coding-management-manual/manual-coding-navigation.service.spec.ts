import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { AppService } from '../../../core/services/app.service';
import { UserBackendService } from '../../../shared/services/user/user-backend.service';
import { ManualCodingNavigationService } from './manual-coding-navigation.service';
import { ManualCodingViewState } from './manual-coding-view-state.service';

describe('Manual coding navigation', () => {
  function setup() {
    const app = {
      selectedWorkspaceId: 7,
      selectedWorkspaceId$: new Subject<number>(),
      authData: { userId: 3, isAdmin: false }
    };
    const getUsers = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        ManualCodingViewState,
        ManualCodingNavigationService,
        { provide: AppService, useValue: app },
        { provide: UserBackendService, useValue: { getUsers } },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({ focus: 'manual-freshness' }) } } }
      ]
    });
    return {
      app,
      getUsers,
      nav: TestBed.inject(ManualCodingNavigationService),
      index: TestBed.inject(ManualCodingViewState).selectedManualTabIndex
    };
  }

  it.each([1, 2, 3])('selects tabs according to the active user at access level %i', accessLevel => {
    const { nav, getUsers, index } = setup();
    getUsers.mockReturnValue(of([{ id: 2, accessLevel: 3 }, { id: 3, accessLevel }]));
    index.set(1);
    nav.loadAccess().subscribe();
    expect(nav.focusRequested).toBe(true);
    expect(nav.activeTab).toBe('planning');
    expect(nav.canManage()).toBe(accessLevel >= 2);
    expect(nav.visibleTabs.includes('completion')).toBe(accessLevel >= 3);
    expect(getUsers).toHaveBeenCalledWith(7);
  });

  it('falls back to execution when a permission lookup fails on the completion tab', () => {
    const {
      nav, getUsers, index, app
    } = setup();
    app.authData.isAdmin = true;
    nav.loadAccess().subscribe();
    expect(getUsers).not.toHaveBeenCalled();
    index.set(nav.tabs.indexOf('completion'));
    app.authData.isAdmin = false;
    getUsers.mockReturnValue(throwError(() => new Error('unavailable')));
    const fallback = jest.fn();
    nav.loadAccess().subscribe(fallback);
    expect(fallback).toHaveBeenCalledWith('execution');
    expect(nav.activeTab).toBe('execution');
    expect(nav.canApply()).toBe(false);
  });

  it('ignores a delayed response for a workspace that was left and revisited', () => {
    const { nav, getUsers, app } = setup();
    const response = new Subject<{ id: number; accessLevel: number }[]>();
    getUsers.mockReturnValue(response);
    nav.loadAccess().subscribe();
    app.selectedWorkspaceId$.next(8);
    app.selectedWorkspaceId$.next(7);
    response.next([{ id: 3, accessLevel: 3 }]);
    expect(nav.canApply()).toBe(false);
    expect(nav.canManage()).toBe(false);
  });
});
