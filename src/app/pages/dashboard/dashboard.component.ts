import { Component, OnInit, computed, effect, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { PdfService } from '../../core/pdf.service';
import { InputFile, RecentFile } from '../../core/models';
import { formatBytes, formatDate } from '../../core/format';
import { FileSelectionService } from '../../core/files';
import { OpenFilesService } from '../../core/open-files.service';
import { RecentInputsService } from '../../core/recent-inputs.service';
import { SettingsService } from '../../core/settings.service';
import { useFileDrop } from '../../core/file-drop';
import { useShortcuts } from '../../core/shortcuts';
import { routerPaths } from '../../core/tool-nav';
import { FileDropZoneComponent } from '../../shared/file-drop-zone.component';
import { DropOverlayComponent } from '../../shared/drop-overlay.component';

interface ToolLink {
  hint: string;
  label: string;
  icon: string;
  route: string;
}

interface ToolChoice {
  label: string;
  icon: string;
  route: string;
  hint: string;
  single?: boolean;
}

const DROP_ACCEPT = /\.(pdf|jpe?g|png|gif|bmp|tiff?|webp|heic|heif)$/i;

@Component({
  selector: 'app-dashboard',
  imports: [RouterLink, FileDropZoneComponent, DropOverlayComponent],
  templateUrl: './dashboard.component.html',
})
export class DashboardComponent implements OnInit {
  readonly fmtBytes = formatBytes;
  readonly fmtDate = formatDate;

  readonly recent = signal<RecentFile[]>([]);
  readonly loading = signal(true);
  readonly outputFolder = signal('');
  /** Files waiting for the user to pick a tool. */
  readonly openFiles = inject(OpenFilesService);
  readonly pending = this.openFiles.dashboardSelection;
  readonly pdfPaths = computed(() => this.pending().filter((path) => /\.pdf$/i.test(path)));
  readonly imagePaths = computed(() => this.pending().filter(isImagePath));
  readonly selectedPdf = signal('');
  readonly pdfForSingleTool = computed(() => {
    const paths = this.pdfPaths();
    return paths.includes(this.selectedPdf()) ? this.selectedPdf() : paths[0];
  });

  readonly greeting = dashboardGreeting();
  readonly showAllTools = signal(false);
  readonly visibleTools = computed(() => this.showAllTools() ? this.tools : this.tools.slice(0, 6));

  readonly tools: ToolLink[] = [
    { label: 'Image to PDF', icon: 'image', route: '/images', hint: 'Create a PDF from images' },
    { label: 'Merge', icon: 'call_merge', route: '/merge', hint: 'Combine files in order' },
    { label: 'Organise', icon: 'reorder', route: '/organize', hint: 'Reorder, rotate, and edit pages' },
    { label: 'Split & extract', icon: 'article', route: '/extract', hint: 'Split files or extract content' },
    { label: 'Fill & Sign', icon: 'edit_document', route: '/fill', hint: 'Fill forms and place marks' },
    { label: 'Convert', icon: 'transform', route: '/convert', hint: 'PDF to editable Word' },
    { label: 'Compress', icon: 'compress', route: '/compress', hint: 'Reduce file size' },
    { label: 'Security', icon: 'security', route: '/security', hint: 'Add or remove a password' },
    { label: 'Metadata', icon: 'info', route: '/metadata', hint: 'Edit document properties' },
  ];

  readonly pdfTools: ToolChoice[] = [
    { label: 'Merge', icon: 'call_merge', route: '/merge', hint: 'Combine with other PDFs' },
    { label: 'Organise', icon: 'reorder', route: '/organize', single: true, hint: 'Reorder or rotate pages' },
    { label: 'Split & extract', icon: 'article', route: '/extract', single: true, hint: 'Divide a PDF or save its pages, text or images' },
    { label: 'Fill & Sign', icon: 'edit_document', route: '/fill', single: true, hint: 'Fill in forms and add a signature' },
    { label: 'Convert', icon: 'transform', route: '/convert', single: true, hint: 'Save as Word' },
    { label: 'Compress', icon: 'compress', route: '/compress', hint: 'Make it smaller' },
    { label: 'Security', icon: 'security', route: '/security', hint: 'Add or remove a password' },
    { label: 'Metadata', icon: 'info', route: '/metadata', single: true, hint: 'Edit properties' },
  ];

  readonly imageChoice: ToolChoice = {
    label: 'Image to PDF', icon: 'image', route: '/images', hint: 'Turn these images into a PDF',
  };

  private readonly launchShownKey = 'pdf-toolbox.launch-files-shown';

  readonly dropActive = useFileDrop({
    accept: DROP_ACCEPT,
    onDrop: (paths) => this.addPending(paths),
  });

  constructor(
    private readonly pdf: PdfService,
    private readonly selection: FileSelectionService,
    private readonly settings: SettingsService,
    public readonly recents: RecentInputsService,
    private readonly router: Router,
  ) {
    useShortcuts({ onOpen: () => void this.askForChoose(), enabled: () => true });
    effect(() => {
      const paths = this.openFiles.pending();
      if (paths.length > 0) this.addPending(this.openFiles.take());
    });
  }

  async ngOnInit(): Promise<void> {
    await this.load();
    // A file opened from the results panel or the app's open-file event.
    const routed = routerPaths();
    if (routed.length > 0) {
      this.addPending(routed);
      const state = { ...window.history.state };
      delete state.paths;
      window.history.replaceState(state, '');
    }
    try {
      const launched = await this.pdf.launchFiles();
      if (launched.length > 0 && !sessionStorage.getItem(this.launchShownKey)) {
        sessionStorage.setItem(this.launchShownKey, '1');
        this.addPending(launched);
      }
    } catch {
      // No command-line hand-off in a plain browser.
    }
  }

  async load(): Promise<void> {
    this.loading.set(true);
    try {
      const dir = await this.settings.outputDir();
      this.outputFolder.set(dir);
      this.recent.set(await this.pdf.recentOutputs(dir));
    } catch {
      this.recent.set([]);
    } finally {
      this.loading.set(false);
    }
  }

  toggleToolDirectory(): void {
    this.showAllTools.update((expanded) => !expanded);
  }

  open(f: RecentFile | { path: string }): void {
    void this.pdf.openPath(f.path);
  }

  reveal(f: RecentFile | { path: string }): void {
    void this.pdf.openFolderOf(f.path);
  }

  async askForChoose(): Promise<void> {
    try {
      const paths = await this.pdf.pickAny(true);
      this.addPending(paths);
    } catch {
      // A dismissed dialog simply leaves the dashboard as it was.
    }
  }

  chooseFor(event: Event, path: string): void {
    const select = event.target as HTMLSelectElement;
    const route = select.value;
    select.value = '';
    if (!route) return;
    void this.router.navigate([route], { state: { paths: [path] } });
  }

  dismissChoice(): void {
    this.pending.set([]);
  }

  async choose(tool: ToolChoice): Promise<void> {
    const paths = this.pathsFor(tool);
    if (paths.length === 0) return;
    if (await this.router.navigate([tool.route], { state: { paths } })) {
      const opened = new Set(paths);
      this.pending.update((pending) => pending.filter((path) => !opened.has(path)));
    }
  }

  pathsFor(tool: ToolChoice): string[] {
    if (tool.route === '/images') return this.imagePaths();
    if (!tool.single) return this.pdfPaths();
    const path = this.pdfForSingleTool();
    return path ? [path] : [];
  }

  fileName(path: string): string {
    return path.split(/[\\/]/).pop() ?? '';
  }

  private addPending(paths: string[]): void {
    const added = this.selection.additions(this.pending(), paths);
    if (added.length > 0) this.pending.update((pending) => [...pending, ...added]);
  }

  isImage(f: InputFile | { name: string }): boolean {
    return isImagePath(f.name);
  }

  async refreshRecent(): Promise<void> {
    await this.load();
  }
}

function isImagePath(path: string): boolean {
  return DROP_ACCEPT.test(path) && !/\.pdf$/i.test(path);
}

function dashboardGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}
