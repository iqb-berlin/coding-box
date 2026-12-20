import { Routes } from '@angular/router';
import { pageTitle } from '../core/page-title.resolver';

export const replayRoutes: Routes = [
  {
    path: 'replay/:testPerson/:unitId/:page/:anchor',
    data: { workspaceLayout: true },
    title: pageTitle('replay'),
    loadComponent: () => import('./components/replay/replay.component').then(m => m.ReplayComponent)
  },
  {
    path: 'replay/:testPerson/:unitId/:page',
    data: { workspaceLayout: true },
    title: pageTitle('replay'),
    loadComponent: () => import('./components/replay/replay.component').then(m => m.ReplayComponent)
  },
  {
    path: 'replay/:testPerson/:unitId',
    data: { workspaceLayout: true },
    title: pageTitle('replay'),
    loadComponent: () => import('./components/replay/replay.component').then(m => m.ReplayComponent)
  },
  {
    path: 'print-view/:unitId',
    title: pageTitle('replay'),
    loadComponent: () => import('./components/replay/replay.component').then(m => m.ReplayComponent)
  },
  {
    path: 'replay/:testPerson',
    data: { workspaceLayout: true },
    title: pageTitle('replay'),
    loadComponent: () => import('./components/replay/replay.component').then(m => m.ReplayComponent)
  },
  {
    path: 'replay',
    data: { workspaceLayout: true },
    title: pageTitle('replay'),
    loadComponent: () => import('./components/replay/replay.component').then(m => m.ReplayComponent)
  }
];
