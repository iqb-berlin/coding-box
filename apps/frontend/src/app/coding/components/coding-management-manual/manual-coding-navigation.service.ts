import { DOCUMENT } from '@angular/common';
import {
  DestroyRef, Injectable, inject, signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { catchError, map, of } from 'rxjs';
import { AppService } from '../../../core/services/app.service';
import { UserBackendService } from '../../../shared/services/user/user-backend.service';
import { takeUntilWorkspaceChanged } from '../../../shared/utils/workspace-request.operator';
import { ManualCodingTab } from './manual-coding-planning';
import { ManualCodingViewState } from './manual-coding-view-state.service';

/** Owns tab availability and preserves the active tab when permissions arrive. */
@Injectable()
export class ManualCodingNavigationService {
  private readonly app = inject(AppService);
  private readonly users = inject(UserBackendService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  private readonly route = inject(ActivatedRoute);
  private readonly index = inject(ManualCodingViewState).selectedManualTabIndex;

  readonly tabs: ManualCodingTab[] = ['preparation', 'planning', 'training', 'execution', 'completion'];
  private readonly basicTabs = this.tabs.filter(tab => tab !== 'completion');
  readonly canApply = signal(false);
  readonly canManage = signal(false);

  get visibleTabs(): ManualCodingTab[] {
    return this.canApply() ? this.tabs : this.basicTabs;
  }

  get activeTab(): ManualCodingTab {
    return this.visibleTabs[this.index()] ?? 'preparation';
  }

  get focusRequested(): boolean {
    return this.route.snapshot.queryParamMap.get('focus') === 'manual-freshness';
  }

  loadAccess() {
    const workspaceId = this.app.selectedWorkspaceId;
    const { userId, isAdmin } = this.app.authData;
    const level = isAdmin || !workspaceId || userId <= 0 ?
      of(isAdmin ? 3 : 0) :
      this.users.getUsers(workspaceId).pipe(
        map(users => users.find(user => user.id === userId)?.accessLevel ?? 0),
        catchError(() => of(0))
      );

    return level.pipe(
      takeUntilWorkspaceChanged(this.app),
      takeUntilDestroyed(this.destroyRef),
      map(accessLevel => {
        const previous = this.activeTab;
        this.canManage.set(accessLevel >= 2);
        this.canApply.set(accessLevel >= 3);
        const index = this.visibleTabs.indexOf(previous);
        this.index.set(index < 0 ? this.visibleTabs.indexOf('execution') : index);
        return this.activeTab === previous ? null : this.activeTab;
      })
    );
  }

  scrollToSection(sectionId: string): void {
    this.document.getElementById(sectionId)?.scrollIntoView({
      behavior: 'smooth',
      block: 'start'
    });
  }
}
