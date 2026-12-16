import { Routes } from '@angular/router';
import type { FillComponent } from './pages/fill/fill.component';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'dashboard' },
  {
    path: 'dashboard',
    loadComponent: () => import('./pages/dashboard/dashboard.component').then((m) => m.DashboardComponent),
  },
  {
    path: 'images',
    loadComponent: () => import('./pages/images/images.component').then((m) => m.ImagesComponent),
  },
  {
    path: 'merge',
    loadComponent: () => import('./pages/merge/merge.component').then((m) => m.MergeComponent),
  },
  // Splitting moved to Extract; keep old deep links working.
  { path: 'merge-split', redirectTo: 'merge' },
  {
    path: 'fill',
    loadComponent: () => import('./pages/fill/fill.component').then((m) => m.FillComponent),
    canDeactivate: [(component: FillComponent) => component.confirmDiscard()],
  },
  {
    path: 'compress',
    loadComponent: () => import('./pages/compress/compress.component').then((m) => m.CompressComponent),
  },
  {
    path: 'security',
    loadComponent: () => import('./pages/security/security.component').then((m) => m.SecurityComponent),
  },
  {
    path: 'metadata',
    loadComponent: () => import('./pages/metadata/metadata.component').then((m) => m.MetadataComponent),
  },
  {
    path: 'organize',
    loadComponent: () => import('./pages/organize/organize.component').then((m) => m.OrganizeComponent),
  },
  {
    path: 'extract',
    loadComponent: () => import('./pages/extract/extract.component').then((m) => m.ExtractComponent),
  },
  {
    path: 'convert',
    loadComponent: () => import('./pages/convert/convert.component').then((m) => m.ConvertComponent),
  },
  {
    path: 'settings',
    loadComponent: () => import('./pages/settings/settings.component').then((m) => m.SettingsComponent),
  },
  { path: '**', redirectTo: 'dashboard' },
];
