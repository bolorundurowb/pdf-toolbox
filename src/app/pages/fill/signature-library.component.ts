import {ChangeDetectionStrategy, Component, OnInit, output, signal} from '@angular/core';
import {invoke} from '@tauri-apps/api/core';
import {open} from '@tauri-apps/plugin-dialog';

export interface SignatureImage {
    dataUrl: string;
    width: number;
    height: number;
}

interface SavedSignature extends SignatureImage {
    id: string;
    name: string;
}

@Component({
    selector: 'app-signature-library',
    templateUrl: './signature-library.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SignatureLibraryComponent implements OnInit {
    readonly signatureSelected = output<SignatureImage>();

    protected readonly pending = signal<SignatureImage | null>(null);
    protected readonly saved = signal<SavedSignature[]>([]);
    protected readonly name = signal('');
    protected readonly editing = signal<string | null>(null);
    protected readonly editedName = signal('');
    protected readonly deleting = signal<string | null>(null);
    protected readonly busy = signal(false);
    protected readonly error = signal('');

    ngOnInit(): void {
        void this.run(async () => {
            this.saved.set(await invoke<SavedSignature[]>('signatures_list'));
        });
    }

    protected importImage(): void {
        void this.run(async () => {
            const path = await open({
                multiple: false,
                directory: false,
                filters: [{name: 'PNG and JPEG images', extensions: ['png', 'jpg', 'jpeg']}],
            });
            if (typeof path !== 'string') return;

            this.pending.set(await invoke<SignatureImage>('signature_import', {path}));
            const fileName = path.split(/[\\/]/).pop() ?? '';
            this.name.set(fileName.replace(/\.[^.]+$/, '').slice(0, 80) || 'Signature');
        });
    }

    protected use(image: SignatureImage): void {
        this.pending.set(null);
        this.signatureSelected.emit({dataUrl: image.dataUrl, width: image.width, height: image.height});
    }

    protected save(image: SignatureImage): void {
        void this.run(async () => {
            const signature = await invoke<SavedSignature>('signature_save', {
                name: this.name(),
                dataUrl: image.dataUrl,
            });
            this.updateSaved([...this.saved(), signature]);
            this.pending.set(null);
        });
    }

    protected startRename(signature: SavedSignature): void {
        this.editedName.set(signature.name);
        this.editing.set(signature.id);
        this.deleting.set(null);
    }

    protected rename(signature: SavedSignature): void {
        const name = this.editedName().trim();
        if (!name) return;

        void this.run(async () => {
            await invoke('signature_rename', {id: signature.id, name});
            this.updateSaved(this.saved().map(item => item.id === signature.id ? {...item, name} : item));
            this.editing.set(null);
        });
    }

    protected delete(signature: SavedSignature): void {
        void this.run(async () => {
            await invoke('signature_delete', {id: signature.id});
            this.saved.update(items => items.filter(item => item.id !== signature.id));
            this.deleting.set(null);
        });
    }

    private updateSaved(items: SavedSignature[]): void {
        this.saved.set(items.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)));
    }

    private async run(action: () => Promise<void>): Promise<void> {
        if (this.busy()) return;

        this.error.set('');
        this.busy.set(true);
        try {
            await action();
        } catch (error) {
            this.error.set(String(error));
        } finally {
            this.busy.set(false);
        }
    }
}
