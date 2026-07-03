// Returns `candidate` only if it is a safe same-origin relative path, else `fallback`.
//
// Prevents open redirects (CWE-601): a `next` (or similar) query param that
// is concatenated onto an origin — e.g. `` `${origin}${next}` `` — is
// dangerous if `next` can smuggle a scheme/host. `next=@evil.com` yields
// `http://localhost:3000@evil.com`, which browsers parse as userinfo@host
// and navigate to `evil.com`. `next=//evil.com` (protocol-relative) and
// `next=https://evil.com` are dangerous for the same reason.
export function safeRelativePath(candidate: string | null | undefined, fallback: string): string {
  if (!candidate) return fallback;
  // must start with a single '/', not '//' (protocol-relative), and contain no scheme or userinfo/host escape
  if (!candidate.startsWith('/')) return fallback;
  if (candidate.startsWith('//')) return fallback;
  if (candidate.includes('://')) return fallback;
  if (candidate.includes('\\')) return fallback; // backslash tricks
  return candidate;
}
