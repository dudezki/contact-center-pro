// The in-app confirm dialog (web/ConfirmDialog.vue, mounted once in the App.vue shell). It replaces
// window.confirm everywhere:
//
//   if (!(await confirmAction({ title: 'Archive Spring renewals?', body: '…', confirmLabel: 'Archive', danger: true,
//     typeToConfirm: item.slug }))) return;
//
// Ordinary questions are a plain Confirm and Cancel. Sensitive or irreversible actions (delete, archive, mark
// completed, revoke a credential, remove saved keys) pass typeToConfirm: the person types that phrase before
// Confirm turns on. Result feedback after the action is a toast (web/toasts.ts), never text in the dialog.
import { reactive } from 'vue';
import type { ConfirmPhrase } from './confirm-match';

export type ConfirmOptions = {
  title: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  // Destructive: the confirm button takes the danger style.
  danger?: boolean;
  // The phrase to type, as shown on screen: a slug, a quote number, a name.
  typeToConfirm?: string;
  // Defaults to true (ids and slugs). Pass false for names and plain words.
  matchCase?: boolean;
};

export type OpenConfirm = {
  id: number;
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
  danger: boolean;
  phrase: ConfirmPhrase | null;
};

export const confirmState = reactive({ current: null as OpenConfirm | null });

let nextId = 1;
let settle: ((ok: boolean) => void) | null = null;

export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  // One dialog at a time: a second question answers the first with "no".
  settle?.(false);
  const phrase = options.typeToConfirm?.trim();
  confirmState.current = {
    id: nextId++,
    title: options.title,
    body: options.body ?? '',
    confirmLabel: options.confirmLabel ?? 'Confirm',
    cancelLabel: options.cancelLabel ?? 'Cancel',
    danger: options.danger ?? false,
    phrase: phrase ? { phrase, matchCase: options.matchCase ?? true } : null,
  };
  return new Promise<boolean>((resolve) => { settle = resolve; });
}

// The usual "you have unsaved changes" question, shared so every screen words it the same.
export function confirmDiscard(what = 'unsaved changes'): Promise<boolean> {
  return confirmAction({ title: `Discard ${what}?`, body: 'What you changed here is not saved.', confirmLabel: 'Discard', cancelLabel: 'Keep editing', danger: true });
}

export function answerConfirm(ok: boolean) {
  const resolve = settle;
  settle = null;
  confirmState.current = null;
  resolve?.(ok);
}
