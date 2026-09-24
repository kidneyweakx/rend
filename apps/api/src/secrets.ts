// Comparing a presented secret against a configured one.
//
// Used by every route authenticated by a shared secret rather than a session:
// the operator bearer token and the RevenueCat webhook header.

const encoder = new TextEncoder();

/**
 * Compare without leaking where the first difference is.
 *
 * Runs over the longer of the two so a short guess does not return faster than
 * a nearly-right one.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}
