import {
  Component, ElementRef, HostListener, OnDestroy, OnInit, computed, signal, viewChild,
} from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';
import type { AnnotationLayer, PDFDocumentProxy, PageViewport, RenderTask } from 'pdfjs-dist';
import { PDF_FILE, useFileDrop } from '../../core/file-drop';
import { stemOf } from '../../core/output-names';
import { PdfRenderService } from '../../core/pdf-render.service';
import { PdfService } from '../../core/pdf.service';
import { RecentInputsService } from '../../core/recent-inputs.service';
import { useShortcuts } from '../../core/shortcuts';
import { routerPaths } from '../../core/tool-nav';
import { DropOverlayComponent } from '../../shared/drop-overlay.component';
import { FileDropZoneComponent } from '../../shared/file-drop-zone.component';
import { SignatureLibraryComponent } from './signature-library.component';

type Kind = 'text' | 'date' | 'checkmark' | 'signature';
type SignatureImage = { dataUrl: string; width: number; height: number };
type Placement = {
  id: number;
  page: number;
  kind: Kind;
  x: number;
  y: number;
  width: number;
  height: number;
  dataUrl: string;
};
type UndoStep = { placements: Placement[] } | { fields: [string, object][] };
type Gesture = {
  original: Placement;
  previous: Placement[];
  resize: boolean;
  pointer: number;
  x: number;
  y: number;
};

const labels: Record<Kind, string> = {
  text: 'Text', date: 'Date', checkmark: 'Checkmark', signature: 'Signature',
};

@Component({
  selector: 'app-fill',
  imports: [DropOverlayComponent, FileDropZoneComponent, SignatureLibraryComponent],
  templateUrl: './fill.component.html',
  styleUrl: './fill.component.css',
})
export class FillComponent implements OnInit, OnDestroy {
  private readonly artwork = viewChild.required<ElementRef<HTMLDivElement>>('artwork');
  private readonly sheet = viewChild.required<ElementRef<HTMLDivElement>>('sheet');
  private doc: PDFDocumentProxy | undefined;
  private layer: AnnotationLayer | undefined;
  private task: RenderTask | undefined;
  private destroyed = false;
  private id = 0;
  private gesture: Gesture | undefined;
  private viewports = new Map<number, PageViewport>();
  private history = signal<UndoStep[]>([]);
  private fieldRevision = signal(0);
  private signed = false;

  readonly source = signal('');
  readonly name = computed(() => this.source().split(/[/\\]/).pop() ?? '');
  readonly page = signal(1);
  readonly pageCount = signal(0);
  readonly zoom = signal(1);
  readonly scale = signal(1);
  readonly viewport = signal<PageViewport | undefined>(undefined);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly result = signal('');
  readonly xfa = signal(false);
  readonly dirty = signal(false);
  readonly hasUndo = computed(() => this.history().length > 0);
  readonly placements = signal<Placement[]>([]);
  readonly current = computed(() => this.placements().filter(({ page }) => page === this.page()));
  readonly selected = signal<number | undefined>(undefined);
  readonly tool = signal<Kind | undefined>(undefined);
  readonly text = signal('');
  readonly date = signal('');
  readonly signature = signal<SignatureImage | undefined>(undefined);
  readonly labels = labels;
  readonly readyToPlace = computed(() => {
    switch (this.tool()) {
      case 'text': return Boolean(this.text().trim());
      case 'date': return Boolean(this.date());
      case 'signature': return Boolean(this.signature());
      case 'checkmark': return true;
      default: return false;
    }
  });
  readonly canSave = computed(() => this.placements().length > 0 || this.fieldRevision() > 0);
  readonly dropActive = useFileDrop({
    accept: PDF_FILE,
    onDrop: ([path]) => void this.open(path),
    enabled: () => !this.busy(),
  });

  constructor(
    private readonly pdf: PdfService,
    private readonly renderer: PdfRenderService,
    private readonly recents: RecentInputsService,
  ) {
    useShortcuts({
      enabled: () => !this.busy(),
      onOpen: () => void this.choose(),
      onRun: () => void this.saveCopy(),
      canRun: () => this.canSave(),
    });
  }

  ngOnInit(): void {
    const path = routerPaths().find((value) => PDF_FILE.test(value));
    if (path) void this.open(path);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.task?.cancel();
    this.layer?.destroy();
    void this.doc?.loadingTask.destroy().catch(() => undefined);
  }

  confirmDiscard(): boolean {
    return !this.busy() && (!this.dirty() || window.confirm('Discard the unsaved Fill & Sign changes?'));
  }

  async choose(): Promise<void> {
    try {
      const [path] = await this.pdf.pickPdfs(false);
      if (path) await this.open(path);
    } catch (error) {
      this.showError(error);
    }
  }

  async open(path: string): Promise<void> {
    if (this.busy() || !this.confirmDiscard()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const doc = await this.renderer.openDocument(path);
      let signed: boolean;
      let hasXfa: boolean;
      try {
        const [signatureStatus, { info }] = await Promise.all([
          invoke<boolean>('has_pdf_signatures', { path }),
          doc.getMetadata(),
        ]);
        signed = signatureStatus;
        hasXfa = doc.isPureXfa || Boolean((info as { IsXFAPresent?: boolean }).IsXFAPresent);
      } catch (error) {
        await doc.loadingTask.destroy();
        throw error;
      }
      if (this.destroyed) {
        await doc.loadingTask.destroy();
        return;
      }
      this.layer?.destroy();
      this.layer = undefined;
      void this.doc?.loadingTask.destroy().catch(() => undefined);
      this.doc = doc;
      this.signed = signed;
      this.source.set(path);
      this.pageCount.set(doc.numPages);
      this.xfa.set(hasXfa);
      this.page.set(1);
      this.zoom.set(1);
      this.result.set('');
      this.selected.set(undefined);
      this.tool.set(undefined);
      this.signature.set(undefined);
      this.text.set('');
      this.date.set('');
      this.viewport.set(undefined);
      this.artwork().nativeElement.replaceChildren();
      this.placements.set([]);
      this.history.set([]);
      this.lastFields = [];
      this.fieldRevision.set(0);
      this.dirty.set(false);
      this.viewports.clear();
      await this.renderPage(1);
      void this.pdf.inspect([path]).then((files) => this.recents.remember(files)).catch(() => undefined);
    } catch (error) {
      this.showError(error);
    } finally {
      this.busy.set(false);
    }
  }

  async navigate(page: number, zoom = this.zoom()): Promise<void> {
    if (this.busy() || !this.doc || page < 1 || page > this.pageCount()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      this.zoom.set(zoom);
      this.selected.set(undefined);
      await this.renderPage(page);
    } catch (error) {
      this.showError(error);
    } finally {
      this.busy.set(false);
    }
  }

  private async renderPage(number: number): Promise<void> {
    const doc = this.doc!;
    const page = await doc.getPage(number);
    const viewport = page.getViewport({ scale: 1 });
    const scale = Math.min(1.35, 780 / viewport.width, 1600 / viewport.height) * this.zoom();
    const display = page.getViewport({ scale });
    const outputScale = Math.min(devicePixelRatio || 1, 2);
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(display.width * outputScale);
    canvas.height = Math.ceil(display.height * outputScale);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    const { AnnotationLayer, AnnotationMode, AnnotationType } = await import('pdfjs-dist');
    if (this.destroyed) return;
    const annotationsPromise = Promise.all([
      page.getAnnotations({ intent: 'display' }),
      doc.getFieldObjects(),
    ]);
    this.task = page.render({
      canvas, viewport: display, annotationMode: AnnotationMode.ENABLE_FORMS,
      transform: [outputScale, 0, 0, outputScale, 0, 0],
    });
    const [, [annotations, fields]] = await Promise.all([this.task.promise, annotationsPromise]);
    this.task = undefined;
    if (this.destroyed) return;

    const div = document.createElement('div');
    div.className = 'annotationLayer';
    div.style.setProperty('--total-scale-factor', String(scale * page.userUnit));
    const formViewport = display.clone({ dontFlip: true });
    const annotationStorage = doc.annotationStorage;
    // Only widgets are interactive here. Links, scripts and PDF actions are not enabled.
    const linkService = {} as Parameters<AnnotationLayer['render']>[0]['linkService'];
    const layer = new AnnotationLayer({
      div, page, viewport: formViewport, annotationStorage, linkService,
      accessibilityManager: undefined, annotationCanvasMap: undefined,
      annotationEditorUIManager: undefined, structTreeLayer: undefined, commentManager: undefined,
    });
    const widgets = annotations.filter((item) => item.annotationType === AnnotationType.WIDGET
      && (item.fieldType === 'Tx' || item.fieldType === 'Ch' || item.checkBox || item.radioButton));
    const storedFields = new Set(Array.from(annotationStorage, ([key]) => key));
    await layer.render({
      div, page, viewport: formViewport, annotationStorage, linkService, renderForms: true,
      enableAnnotationEditing: false, enableScripting: false, annotations: widgets,
      fieldObjects: fields ? new Map(Object.entries(fields)) : null,
    });
    // Rendering a preselected radio can populate default values for its siblings.
    for (const [key] of annotationStorage) {
      if (!storedFields.has(key)) annotationStorage.remove(key);
    }
    const widgetLabels = new Map(widgets.map((item) => [
      String(item.id), item.alternativeText || item.fieldName || 'PDF form field',
    ]));
    for (const control of div.querySelectorAll<HTMLInputElement>('input, textarea, select')) {
      const id = control.dataset['elementId'];
      if (id && !control.hasAttribute('aria-label')) {
        control.setAttribute('aria-label', widgetLabels.get(id) ?? control.name);
      }
    }
    if (this.destroyed) {
      layer.destroy();
      return;
    }

    div.addEventListener('input', () => this.recordFields());
    div.addEventListener('change', () => this.recordFields());
    this.layer?.destroy();
    this.layer = layer;
    this.artwork().nativeElement.replaceChildren(canvas, div);
    this.viewports.set(number, viewport);
    this.viewport.set(viewport);
    this.scale.set(scale);
    this.page.set(number);
  }

  private lastFields: [string, object][] = [];

  private recordFields(): void {
    const doc = this.doc;
    if (!doc || this.destroyed) return;
    const next = structuredClone(Array.from(doc.annotationStorage)) as [string, object][];
    if (JSON.stringify(next) === JSON.stringify(this.lastFields)) return;
    this.pushUndo({ fields: this.lastFields });
    this.lastFields = next;
    this.fieldRevision.set(next.length);
  }

  selectTool(kind: Kind): void {
    this.tool.set(this.tool() === kind ? undefined : kind);
    this.selected.set(undefined);
  }

  chooseSignature(signature: SignatureImage): void {
    this.signature.set(signature);
  }

  place(event?: MouseEvent): void {
    const viewport = this.viewport();
    const kind = this.tool();
    if (this.busy() || !viewport || !kind || !this.readyToPlace()) {
      if (!kind) this.selected.set(undefined);
      return;
    }
    const page = this.sheet().nativeElement.getBoundingClientRect();
    const x = event ? (event.clientX - page.left) / this.scale() : viewport.width / 2;
    const y = event ? (event.clientY - page.top) / this.scale() : viewport.height / 2;
    const image = this.overlayImage(kind);
    const fit = Math.min(1, viewport.width / image.width, viewport.height / image.height);
    const width = image.width * fit;
    const height = image.height * fit;
    const placement = {
      id: ++this.id, page: this.page(), kind, ...image, width, height,
      x: clamp(x - width / 2, viewport.width - width),
      y: clamp(y - height / 2, viewport.height - height),
    };
    this.pushUndo({ placements: this.placements() });
    this.placements.update((items) => [...items, placement]);
    this.selected.set(placement.id);
    this.tool.set(undefined);
  }

  private overlayImage(kind: Kind): SignatureImage {
    if (kind === 'signature') {
      const signature = this.signature()!;
      const ratio = Math.min(145 / signature.width, 58 / signature.height);
      return { ...signature, width: signature.width * ratio, height: signature.height * ratio };
    }

    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d')!;
    const font = '14px Arial, sans-serif';
    const text = kind === 'date' ? this.date() : this.text().trim();
    context.font = font;
    const width = kind === 'checkmark' ? 18 : Math.ceil(context.measureText(text).width) + 6;
    const height = 20;
    const resolution = Math.min(3, 4096 / width);
    canvas.width = Math.ceil(width * resolution);
    canvas.height = Math.ceil(height * resolution);
    context.scale(resolution, resolution);
    context.fillStyle = '#17243a';
    context.strokeStyle = '#17243a';
    if (kind === 'checkmark') {
      context.lineWidth = 2.4;
      context.lineCap = 'round';
      context.lineJoin = 'round';
      context.beginPath();
      context.moveTo(3.5, 10);
      context.lineTo(7.5, 14);
      context.lineTo(14.5, 5.5);
      context.stroke();
    } else {
      context.font = font;
      context.textBaseline = 'middle';
      context.fillText(text, 3, height / 2);
    }
    return { dataUrl: canvas.toDataURL('image/png'), width, height };
  }

  startGesture(event: PointerEvent, item: Placement, resize = false): void {
    if (this.busy() || event.button !== 0) return;
    event.stopPropagation();
    this.selected.set(item.id);
    this.tool.set(undefined);
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    this.gesture = {
      original: item, previous: this.placements(), resize, pointer: event.pointerId,
      x: event.clientX, y: event.clientY,
    };
  }

  moveGesture(event: PointerEvent): void {
    const drag = this.gesture;
    if (!drag || drag.pointer !== event.pointerId) return;
    const dx = (event.clientX - drag.x) / this.scale();
    const dy = (event.clientY - drag.y) / this.scale();
    this.updateGeometry(drag.original, dx, dy, drag.resize);
  }

  endGesture(event: PointerEvent, cancelled = false): void {
    const drag = this.gesture;
    if (!drag || drag.pointer !== event.pointerId) return;
    this.gesture = undefined;
    if (cancelled) {
      this.placements.set(drag.previous);
    } else if (this.placements() !== drag.previous) {
      this.pushUndo({ placements: drag.previous });
    }
  }

  private updateGeometry(item: Placement, dx: number, dy: number, resize: boolean): void {
    const viewport = this.viewport()!;
    let { x, y, width, height } = item;
    if (resize) {
      const change = (dx * width + dy * height) / (width ** 2 + height ** 2);
      const max = Math.min((viewport.width - x) / width, (viewport.height - y) / height);
      const min = Math.min(1, 8 / Math.max(width, height));
      const ratio = Math.max(min, Math.min(max, 1 + change));
      width *= ratio;
      height *= ratio;
    } else {
      x = clamp(x + dx, viewport.width - width);
      y = clamp(y + dy, viewport.height - height);
    }
    const current = this.placements().find(({ id }) => id === item.id);
    if (!current || (current.x === x && current.y === y && current.width === width && current.height === height)) return;
    this.placements.update((items) => items.map((value) => value.id === item.id
      ? { ...item, x, y, width, height } : value));
  }

  deleteSelected(): void {
    if (this.busy() || !this.selected()) return;
    this.pushUndo({ placements: this.placements() });
    this.placements.update((items) => items.filter(({ id }) => id !== this.selected()));
    this.selected.set(undefined);
  }

  handlePlacementKey(event: KeyboardEvent, item: Placement, resize = event.shiftKey): void {
    if (this.busy()) return;
    const step = 2;
    const movement: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    };
    const change = movement[event.key];
    if (!change) return;
    event.preventDefault();
    const previous = this.placements();
    this.updateGeometry(item, ...change, resize);
    if (previous !== this.placements()) this.pushUndo({ placements: previous });
  }

  @HostListener('document:keydown', ['$event'])
  keyboard(event: KeyboardEvent): void {
    if (this.busy() || event.defaultPrevented || document.querySelector('dialog:modal')) return;
    if ((event.target as HTMLElement | null)?.closest('input,textarea,select,[contenteditable]')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !event.shiftKey) {
      event.preventDefault();
      void this.undo();
    } else if (event.key === 'Delete' && this.selected()) {
      event.preventDefault();
      this.deleteSelected();
    } else if (event.key === 'Escape') {
      this.tool.set(undefined);
      this.selected.set(undefined);
    }
  }

  private pushUndo(step: UndoStep): void {
    this.history.update((steps) => [...steps.slice(-99), step]);
    this.dirty.set(true);
    this.result.set('');
  }

  async undo(): Promise<void> {
    if (this.busy()) return;
    const steps = this.history();
    const step = steps.at(-1);
    if (!step) return;
    this.history.set(steps.slice(0, -1));
    if ('placements' in step) {
      this.placements.set(step.placements);
      this.selected.set(undefined);
    } else if (this.doc) {
      const storage = this.doc.annotationStorage;
      for (const [key] of storage) storage.remove(key);
      for (const [key, value] of step.fields) storage.setValue(key, structuredClone(value));
      this.lastFields = step.fields;
      this.fieldRevision.set(step.fields.length);
      await this.navigate(this.page());
    }
    this.dirty.set(this.history().length > 0 || this.canSave());
    this.result.set('');
  }

  async saveCopy(): Promise<void> {
    const doc = this.doc;
    if (!doc || this.busy() || !this.canSave()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const allowInvalidatingSignatures = this.signed
        && window.confirm('This PDF has digital signatures. Saving edits will invalidate them in the copy. Continue?');
      if (this.signed && !allowInvalidatingSignatures) return;
      const outputPath = await save({
        defaultPath: stemOf(this.name()) + ' (filled).pdf',
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (!outputPath) return;
      const placements = this.placements().map((item) => this.exportPlacement(item));
      const editedPdf = doc.annotationStorage.size ? Array.from(await doc.saveDocument()) : null;
      await invoke('fill_and_sign_pdf', {
        sourcePath: this.source(), outputPath, editedPdf, placements, allowInvalidatingSignatures,
      });
      if (this.destroyed) return;
      this.dirty.set(false);
      this.result.set(outputPath);
    } catch (error) {
      this.showError(error);
    } finally {
      this.busy.set(false);
    }
  }

  private exportPlacement(item: Placement) {
    const viewport = this.viewports.get(item.page)!;
    const [e, f] = viewport.convertToPdfPoint(item.x, item.y + item.height);
    const [rightX, rightY] = viewport.convertToPdfPoint(item.x + item.width, item.y + item.height);
    const [topX, topY] = viewport.convertToPdfPoint(item.x, item.y);
    return {
      page: item.page,
      transform: [rightX - e, rightY - f, topX - e, topY - f, e, f],
      png: Array.from(atob(item.dataUrl.split(',')[1]), (character) => character.charCodeAt(0)),
    };
  }

  async revealCopy(): Promise<void> {
    try {
      await this.pdf.openFolderOf(this.result());
    } catch (error) {
      this.showError(error);
    }
  }

  private showError(error: unknown): void {
    if (!this.destroyed) this.error.set(error instanceof Error ? error.message : String(error));
  }
}

function clamp(value: number, max: number): number {
  return Math.max(0, Math.min(value, max));
}
