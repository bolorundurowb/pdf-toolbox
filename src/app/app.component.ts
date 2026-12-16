import { Component, OnDestroy, OnInit, computed, effect, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import type { Subscription } from 'rxjs';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { NAV_GROUPS, NAV_ITEMS, SETTINGS_ITEM } from './core/nav.config';
import { PdfService } from './core/pdf.service';
import { FileSelectionService } from './core/files';
import { OpenFilesService } from './core/open-files.service';
import { SettingsService } from './core/settings.service';
import { UpdateService } from './core/update.service';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  templateUrl: './app.component.html',
})
export class AppComponent implements OnInit, OnDestroy {
  readonly navGroups = NAV_GROUPS;
  readonly settingsItem = SETTINGS_ITEM;

  private readonly route = signal('/dashboard');
  private readonly systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
  private readonly systemDark = signal(this.systemTheme.matches);
  private readonly syncSystemTheme = (event: MediaQueryListEvent) => this.systemDark.set(event.matches);
  readonly currentPage = computed(() =>
    [...NAV_ITEMS, SETTINGS_ITEM].find((item) => item.route === this.route())?.label ?? 'Dashboard',
  );
  readonly isDark = computed(() => {
    const theme = this.settings.settings().theme;
    return theme === 'dark' || (theme === 'system' && this.systemDark());
  });

  private readonly navigation: Subscription;
  private unlisten?: UnlistenFn;

  constructor(
    public readonly selection: FileSelectionService,
    public readonly settings: SettingsService,
    public readonly updates: UpdateService,
    private readonly pdf: PdfService,
    private readonly openFiles: OpenFilesService,
    private readonly router: Router,
  ) {
    this.navigation = this.router.events.subscribe((event) => {
      if (event instanceof NavigationEnd) {
        this.route.set(event.urlAfterRedirects.split(/[?#]/, 1)[0]);
      }
    });
    this.systemTheme.addEventListener('change', this.syncSystemTheme);
    // Start or stop the six-hour update timer as the preference changes.
    effect(() => {
      this.settings.settings().autoUpdate;
      this.updates.syncSchedule();
    });
  }

  toggleTheme(): void {
    this.settings.update({ theme: this.isDark() ? 'light' : 'dark' });
  }

  async ngOnInit(): Promise<void> {
    try {
      this.unlisten = await this.pdf.listenForOpenFiles((paths) => {
        // A second launch (double-clicking a PDF) belongs on the dashboard,
        // where the user picks a tool. The signal also covers the case where
        // the dashboard is already showing.
        this.openFiles.show(paths);
        void this.router.navigate(['/dashboard']);
      });
    } catch {
      // Outside the Tauri shell there is no single-instance event.
    }
  }

  ngOnDestroy(): void {
    this.unlisten?.();
    this.navigation.unsubscribe();
    this.systemTheme.removeEventListener('change', this.syncSystemTheme);
  }

  openReleases(): void {
    this.updates.openReleases();
  }

  /** Release tags already carry a leading `v` (`v1.2.0`); strip it so the UI doesn't show `vv1.2.0`. */
  bare(version: string | undefined): string {
    return (version ?? '').replace(/^v/i, '');
  }
}
