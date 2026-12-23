/** Plain-language errors: what failed, why, and what to do about it. */

const KNOWN: { test: RegExp; why: string; next: string }[] = [
  { test: /in use by another|being used by another|os error (32|33)\b/i, why: "Another program is using it.", next: "Close that program and try again." },
  { test: /access (is )?denied|permission denied|os error 5\b/i, why: "Windows denied access.", next: "Close any app using it, or restart Sift as administrator, then try again." },
  { test: /no longer exists|cannot find the (file|path)|no such file|not found|os error [23]\b/i, why: "It's no longer there.", next: "Rescan to update the list." },
  { test: /no space left|not enough space|os error 112\b/i, why: "The drive is full.", next: "Empty the trash from History to make room." },
  { test: /no scan yet|suggestion no longer exists|group no longer exists/i, why: "The results have changed.", next: "Rescan and try again." },
  { test: /failed to fetch|networkerror|github answered/i, why: "GitHub couldn't be reached.", next: "Check your connection and try again." },
  { test: /already running/i, why: "A scan is already running.", next: "Wait for it to finish." },
  { test: /elevation was cancelled/i, why: "The Windows prompt was declined.", next: "Choose Yes in the prompt to continue." },
];

const raw = (e: unknown) => String(e instanceof Error ? e.message : e).trim();

/** `what` is the failed action, e.g. "Couldn't move 3 items". */
export function describeError(what: string, e: unknown): { text: string; detail?: string[] } {
  const msg = raw(e);
  const k = KNOWN.find((k) => k.test.test(msg));
  if (k) return { text: `${what}. ${k.why} ${k.next}`, detail: [msg] };
  // Sift's own messages are already sentences: show them as they are
  return { text: msg ? `${what}. ${msg.replace(/\.?$/, ".")}` : `${what}.` };
}
