export const minPasswordLength = 8;
// Supabase hashes with bcrypt, which accepts at most 72 bytes.
const maxPasswordBytes = 72;

export type PasswordStrength = { score: 0 | 1 | 2 | 3 | 4; label: '' | 'Weak' | 'Fair' | 'Good' | 'Strong' };
const labels = ['', 'Weak', 'Fair', 'Good', 'Strong'] as const;
const common = /password|passw0rd|p@ssw[o0]rd|qwerty|asdfgh|zxcvbn|abcdef|letmein|welcome|iloveyou|admin|journey|buddy|\d*(?:0123|1234|2345|3456|4567|5678|6789|7890)\d*|(.)\1{2,}/gi;

/** A guide only: length and variety, ignoring well-known words, number runs and repeated characters. */
export function passwordStrength(value: string): PasswordStrength {
  if (!value) return { score: 0, label: '' };
  // Nothing beyond the accepted length matters, and a huge paste must not slow the page.
  const rest = value.slice(0, 128).replace(common, '');
  let score = 1;
  if (value.length >= minPasswordLength && rest.length >= 6 && new Set(rest).size >= 5) {
    const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z\d]/].filter(kind => kind.test(rest)).length;
    score += Number(rest.length >= 12) + Number(rest.length >= 16) + Number(kinds >= 2) + Number(kinds >= 3);
  }
  const capped = Math.min(score, 4) as 1 | 2 | 3 | 4;
  return { score: capped, label: labels[capped] };
}

/** The rules a new password must meet. The strength guide never blocks. */
export function newPasswordProblem(password: string, confirmation: string): string | null {
  if (password.length < minPasswordLength) return `Use at least ${minPasswordLength} characters.`;
  if (new TextEncoder().encode(password).length > maxPasswordBytes) return 'This password is too long. Use a shorter one.';
  if (password !== confirmation) return 'The passwords don’t match.';
  return null;
}
