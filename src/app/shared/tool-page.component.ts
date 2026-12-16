import { Component, input } from '@angular/core';

/**
 * The common shell for every tool page: title, description, a scrolling body
 * with an options column, and a footer action bar.
 *
 * Projected slots: default body, `[tool-header-actions]`, `[tool-options]`,
 * `[tool-summary]`, and `[tool-actions]`.
 */
@Component({
  selector: 'app-tool-page',
  host: { class: 'workspace-page' },
  template: `
    <div class="tool-workspace">
      <header class="tool-heading">
        <div class="min-w-0">
          @if (category()) {
            <p class="workspace-kicker">{{ category() }}</p>
          }
          <h1 class="workspace-title">{{ title() }}</h1>
          @if (description()) {
            <p class="text-body-md text-on-surface-variant mt-1">{{ description() }}</p>
          }
        </div>
        <ng-content select="[tool-header-actions]" />
      </header>

      <div class="tool-columns">
        <div class="tool-body">
          <ng-content />
        </div>
        <aside class="tool-options">
          <ng-content select="[tool-options]" />
        </aside>
      </div>

      <footer class="tool-footer">
        <div class="min-w-0 text-body-md text-on-surface-variant">
          <ng-content select="[tool-summary]" />
        </div>
        <div class="flex flex-wrap items-center justify-end gap-3">
          <ng-content select="[tool-actions]" />
        </div>
      </footer>
    </div>
  `,
})
export class ToolPageComponent {
  readonly title = input.required<string>();
  readonly category = input('');
  readonly description = input('');
}
