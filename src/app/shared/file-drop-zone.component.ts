import { Component, input, output } from '@angular/core';

/**
 * The one dashed file area used by every tool. Keyboard reachable as a button:
 * Enter and Space open the file chooser, just like a click.
 */
@Component({
  selector: 'app-file-drop-zone',
  template: `
    <div
      role="button"
      tabindex="0"
      (click)="choose.emit()"
      (keydown.enter)="activate($event)"
      (keydown.space)="activate($event)"
      class="workspace-drop"
      [class.workspace-drop-active]="active()"
      [class.workspace-drop-compact]="compact()"
    >
      <span class="workspace-glyph">
        <span aria-hidden="true" class="material-symbols-outlined icon-md">{{ icon() }}</span>
      </span>
      <span class="min-w-0 flex-1">
        <span class="block font-bold">{{ title() }}</span>
        <span class="block text-body-sm text-text-muted mt-0.5">{{ hint() }}</span>
      </span>
      <span class="btn-action shrink-0">
        <span aria-hidden="true" class="material-symbols-outlined icon-sm">folder_open</span>
        Choose files
      </span>
    </div>
  `,
})
export class FileDropZoneComponent {
  readonly title = input('Drag and drop files here');
  readonly hint = input('or choose files from your computer');
  readonly icon = input('cloud_upload');
  readonly active = input(false);
  readonly compact = input(false);
  readonly choose = output<void>();

  protected activate(event: Event): void {
    event.preventDefault();
    this.choose.emit();
  }
}
