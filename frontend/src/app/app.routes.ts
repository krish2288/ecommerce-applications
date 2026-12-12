import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./features/foundation/foundation').then((m) => m.Foundation),
    title: 'BREVIK — Architectural Commerce',
  },
  {
    path: '**',
    redirectTo: '',
  },
];
