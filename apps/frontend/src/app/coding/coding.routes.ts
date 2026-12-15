import { Routes } from '@angular/router';
import { pageTitle } from '../core/page-title.resolver';
import { canActivateAuth } from '../core/guards/auth.guard';
import { canActivatePersonalCodingJobs } from '../core/guards/personal-coding-jobs.guard';

export const codingRoutes: Routes = [
  {
    path: 'coding-manual',
    data: { workspaceLayout: true },
    title: pageTitle('manual'),
    canActivate: [canActivateAuth],
    loadComponent: () => import('./components/coding-management-manual/coding-management-manual.component').then(m => m.CodingManagementManualComponent)
  },
  {
    path: 'test-person-coding/:workspace_id',
    redirectTo: '/workspace-admin/:workspace_id/coding/autocoding',
    pathMatch: 'full'
  },
  {
    path: 'coding',
    data: { workspaceLayout: true },
    title: pageTitle('coding'),
    canActivate: [canActivatePersonalCodingJobs],
    loadComponent: () => import('./components/my-coding-jobs/my-coding-jobs.component').then(m => m.MyCodingJobsComponent)
  }
];
