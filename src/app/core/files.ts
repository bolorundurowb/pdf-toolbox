import { Injectable, signal } from '@angular/core';

type FilePath = string | { path: string };

function pathOf(file: FilePath): string {
  return typeof file === 'string' ? file : file.path;
}

@Injectable({ providedIn: 'root' })
export class FileSelectionService {
  private readonly message = signal('');
  readonly warning = this.message.asReadonly();
  private timer?: ReturnType<typeof setTimeout>;

  additions<T extends FilePath>(current: readonly FilePath[], incoming: readonly T[]): T[] {
    const seen = new Set(current.map(pathOf));
    const added = incoming.filter((file) => {
      const path = pathOf(file);
      if (seen.has(path)) return false;
      seen.add(path);
      return true;
    });

    const skipped = incoming.length - added.length;
    if (skipped > 0) {
      this.message.set(skipped === 1
        ? 'File already in the list. Duplicate skipped.'
        : `${skipped} duplicate files skipped because they are already in the list.`);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.message.set(''), 5000);
    }
    return added;
  }
}
