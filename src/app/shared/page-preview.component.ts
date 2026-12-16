import { AfterViewInit, Component, ElementRef, OnDestroy, input, output, viewChild } from '@angular/core';
import { PageThumbComponent } from './page-thumb.component';

/** Large single-page preview, opened from a page grid tile. */
@Component({
  selector: 'app-page-preview',
  imports: [PageThumbComponent],
  template: `
    <dialog #dialog aria-label="Page preview" (close)="close.emit()"
            (click)="$event.target === dialog && dialog.close()"
            class="m-auto bg-transparent p-0 max-w-[min(92vw,64rem)] max-h-[92vh] backdrop:bg-black/60 backdrop:backdrop-blur-sm">
      <div class="bg-surface text-on-surface rounded-2xl shadow-2xl p-4 max-h-[92vh] flex flex-col gap-3">
        <div class="flex items-center justify-between gap-4 px-1">
          <p class="text-body-md font-medium text-on-surface">Page {{ page() }}</p>
          <button type="button" autofocus (click)="dialog.close()" aria-label="Close preview" title="Close"
                  class="w-8 h-8 grid place-items-center rounded-lg text-on-surface-variant hover:bg-surface-container">
            <span aria-hidden="true" class="material-symbols-outlined icon-sm">close</span>
          </button>
        </div>
        <div class="min-h-0 overflow-auto custom-scrollbar rounded-lg bg-white">
          <app-page-thumb class="block w-[min(80vw,48rem)]" [path]="path()" [page]="page()" [rotate]="rotate()" [width]="900" />
        </div>
      </div>
    </dialog>
  `,
})
export class PagePreviewComponent implements AfterViewInit, OnDestroy {
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  readonly path = input.required<string>();
  readonly page = input.required<number>();
  readonly rotate = input(0);
  readonly close = output<void>();

  ngAfterViewInit(): void {
    this.dialog().nativeElement.showModal();
  }

  ngOnDestroy(): void {
    this.dialog().nativeElement.close();
  }
}
