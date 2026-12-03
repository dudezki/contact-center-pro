// Pure rules for the type-to-confirm dialog (web/ConfirmDialog.vue, web/confirm.ts). Kept apart from Vue and the
// DOM so tests/toasts.test.ts can check them directly.

export type ConfirmPhrase = {
  // What the person must type, exactly as it is shown on screen (a slug, a quote number, a name).
  phrase: string;
  // Ids and slugs must match case; names and words the person reads in prose need not.
  matchCase: boolean;
};

// Surrounding spaces never count; inner text must match. Case counts only for ids.
export function phraseMatches(typed: string, expected: ConfirmPhrase): boolean {
  const want = expected.phrase.trim();
  if (!want) return true;
  const got = typed.trim();
  return expected.matchCase ? got === want : got.toLocaleLowerCase() === want.toLocaleLowerCase();
}

// The dialog may confirm when no phrase is asked for, or the typed text matches it.
export function canConfirm(typed: string, expected: ConfirmPhrase | null | undefined): boolean {
  return !expected || phraseMatches(typed, expected);
}


// A phone number's last digits, the part people read back: "+1 415 555 0142" gives "0142".
export function lastDigits(value: string, count = 4): string {
  return value.replace(/\D/g, '').slice(-count);
}
