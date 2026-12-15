import { Component, OnInit, computed, signal } from '@angular/core';
import { PdfService } from '../../core/pdf.service';
import { FileSelectionService } from '../../core/files';
import { createRunner } from '../../core/runner';
import { InputFile } from '../../core/models';
import { formatBytes, pluralize } from '../../core/format';
import { SettingsService } from '../../core/settings.service';
import { RecentInputsService } from '../../core/recent-inputs.service';
import { ProcessStatusComponent } from '../../shared/process-status.component';
import { DropOverlayComponent } from '../../shared/drop-overlay.component';
import { ToolPageComponent } from '../../shared/tool-page.component';
import { FileDropZoneComponent } from '../../shared/file-drop-zone.component';
import { PageThumbComponent } from '../../shared/page-thumb.component';
import { PDF_FILE, useFileDrop } from '../../core/file-drop';
import { useShortcuts } from '../../core/shortcuts';
import { mergeSuggestion, outputBase } from '../../core/output-names';
import { routerPaths } from '../../core/tool-nav';
import { pageRangeError, parseRanges, rangesToPages } from '../../core/page-ranges';
import { ReorderEvent, ReorderItemDirective, applyReorder } from '../../shared/reorder.directive';

interface MergeItem extends InputFile {
  key: number;
  /** Optional page range for this input; empty means every page. */
  range: string;
  rangeError: string;
}

/**
 * Merges several PDFs into one.
 *
 * Splitting used to share this page behind a tab that was easy to miss — it now
 * lives on the Extract page, where page selection already happens.
 */
@Component({
  selector: 'app-merge',
  imports: [
    ProcessStatusComponent, ReorderItemDirective, DropOverlayComponent,
    ToolPageComponent, FileDropZoneComponent, PageThumbComponent,
  ],
  templateUrl: './merge.component.html',
})
export class MergeComponent implements OnInit {
  readonly fmtBytes = formatBytes;
  readonly runner = createRunner(() => void this.pdf.cancelJob());

  readonly files = signal<MergeItem[]>([]);
  readonly optimize = signal(false);
  readonly outputName = signal('');
  private nextKey = 1;

  /** Accepts PDFs dragged in from the OS, which the dropzone always promised. */
  readonly dropActive = useFileDrop({
    accept: PDF_FILE,
    onDrop: (paths) => void this.ingestFrom(paths),
    enabled: () => this.runner.stage() === 'idle',
  });

  readonly okFiles = computed(() => this.files().filter((f) => !f.error));
  readonly totalSize = computed(() => this.okFiles().reduce((a, f) => a + f.size, 0));
  readonly totalPages = computed(() => this.okFiles().reduce((a, f) => a + this.pagesFor(f).length, 0));
  readonly preparing = signal(false);
  readonly canRun = computed(() => !this.preparing() && this.okFiles().length >= 2 && this.okFiles().every((f) => !f.rangeError));
  readonly outputFolder = signal('');
  readonly jobFolder = signal('');
  readonly asksForFolder = computed(() => this.settings.settings().askEveryTime);
  readonly outputFilename = computed(() => {
    const base = outputBase(this.outputName(), this.suggestedName(), /\.pdf$/i);
    // Match the filename substitutions used by the PDF writer.
    return `${base.replace(/[\\/]/g, '-').replace(/[<>:"|?*\p{Cc}]/gu, '_')}.pdf`;
  });
  readonly suggestedName = computed(() => mergeSuggestion(this.okFiles()));

  constructor(
    public readonly pdf: PdfService,
    private readonly selection: FileSelectionService,
    private readonly settings: SettingsService,
    private readonly recents: RecentInputsService,
  ) {
    useShortcuts({
      onOpen: () => void this.addFiles(),
      onRun: () => void this.process(),
      enabled: () => this.runner.stage() === 'idle',
      canRun: () => this.canRun(),
    });
  }

  async ngOnInit(): Promise<void> {
    void this.settings.outputDir().then((path) => this.outputFolder.set(path)).catch(() => {});
    const paths = routerPaths().filter((path) => PDF_FILE.test(path));
    if (paths.length > 0) await this.ingestFrom(paths);
  }

  async addFiles(): Promise<void> {
    await this.runner.attempt(async () => this.ingest(await this.pdf.pickPdfs(true)));
  }

  private async ingestFrom(paths: string[]): Promise<void> {
    await this.runner.attempt(() => this.ingest(paths));
  }

  private async ingest(paths: string[]): Promise<void> {
    const candidates = this.selection.additions(this.files(), paths);
    if (!candidates.length) return;
    const inspected = await this.pdf.inspect(candidates);
    const added = this.selection.additions(this.files(), inspected.filter((f) => f.kind === 'pdf'))
      .map((f) => ({ ...f, key: this.nextKey++, range: '', rangeError: '' }));
    if (!added.length) return;
    this.files.update((current) => [...current, ...added]);
    this.recents.remember(added);
  }

  remove(i: number): void {
    this.files.update((cur) => cur.filter((_, x) => x !== i));
  }

  clearAll(): void {
    if (this.files().length > 0 && !window.confirm('Remove all files from this list?')) return;
    this.files.set([]);
  }

  onReorder(event: ReorderEvent): void {
    this.files.update((cur) => applyReorder(cur, event));
  }

  setRange(i: number, value: string): void {
    this.files.update((cur) => cur.map((f, x) => x === i
      ? { ...f, range: value, rangeError: pageRangeError(value, f.pages ?? 0) }
      : f));
  }

  /** Page numbers this row will contribute, honouring its range text. */
  pagesFor(f: MergeItem): number[] {
    if (f.rangeError) return [];
    const count = f.pages ?? 0;
    const text = f.range.trim();
    if (!text) return Array.from({ length: count }, (_, i) => i + 1);
    return rangesToPages(parseRanges(text, count));
  }

  fileMeta(f: MergeItem): string {
    const chosen = this.pagesFor(f).length;
    const pages = f.pages != null ? pluralize(f.pages, 'page') : '— pages';
    const selection = f.range.trim() && !f.rangeError ? `${chosen} of ` : '';
    return `${selection}${pages} • ${formatBytes(f.size)}`;
  }

  async changeJobFolder(): Promise<void> {
    if (this.preparing()) return;
    this.preparing.set(true);
    try {
      await this.runner.attempt(async () => {
        const folder = await this.settings.pickOutputFolder(this.jobFolder() || this.outputFolder());
        if (folder) this.jobFolder.set(folder);
      });
    } finally {
      this.preparing.set(false);
    }
  }

  async process(): Promise<void> {
    if (!this.canRun() || this.runner.stage() !== 'idle') return;
    const filename = this.outputFilename();
    const files = this.okFiles();
    const options = {
      optimize: this.optimize(),
      outputName: filename,
      pageRanges: files.map((f) => f.range.trim()),
    };
    this.preparing.set(true);
    try {
      await this.runner.attempt(async () => {
        const outDir = this.jobFolder() || await this.settings.resolveOutputDir();
        if (!outDir) return;
        const onConflict = await this.settings.resolveConflict(outDir, [filename]);
        await this.runner.run((op) => this.pdf.mergePdfs(
          files.map((f) => f.path), { ...options, onConflict }, outDir, op,
        ));
      });
    } finally {
      this.preparing.set(false);
    }
  }

  reset(): void {
    this.runner.reset();
    this.files.set([]);
    this.outputName.set('');
    this.optimize.set(false);
    this.jobFolder.set('');
  }

  openResultFolder(): void {
    const r = this.runner.result();
    if (r?.outDir) void this.pdf.openFolder(r.outDir);
  }
}
