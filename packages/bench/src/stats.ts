// Statistics for comparing conditions: Wilson intervals for a proportion and Fisher's exact test for two. Small,
// exact methods, because cells hold tens of episodes and often sit at 0 or n.

/** Wilson score interval for k successes in n trials, at 95%. Returns [low, high] in 0..1; [0, 1] when n is 0. */
export function wilson(k: number, n: number): [number, number] {
  if (n === 0) return [0, 1];
  const z = 1.959963984540054;
  const p = k / n;
  const denominator = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denominator;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

const logFactorials: number[] = [0];

function logFactorial(n: number): number {
  for (let index = logFactorials.length; index <= n; index++) logFactorials[index] = (logFactorials[index - 1] as number) + Math.log(index);
  return logFactorials[n] as number;
}

/**
 * Two-sided Fisher's exact test for the 2x2 table [[a, b], [c, d]] (rows: groups; columns: yes, no). The p-value
 * sums the probabilities of every table with the same margins that is no more likely than the observed one.
 */
export function fisherExact(a: number, b: number, c: number, d: number): number {
  const row1 = a + b;
  const row2 = c + d;
  const col1 = a + c;
  const n = row1 + row2;
  const logP = (x: number) =>
    logFactorial(row1) +
    logFactorial(row2) +
    logFactorial(col1) +
    logFactorial(n - col1) -
    (logFactorial(x) + logFactorial(row1 - x) + logFactorial(col1 - x) + logFactorial(row2 - col1 + x) + logFactorial(n));
  const observed = logP(a);
  let p = 0;
  for (let x = Math.max(0, col1 - row2); x <= Math.min(row1, col1); x++) {
    const value = logP(x);
    if (value <= observed + 1e-7) p += Math.exp(value);
  }
  return Math.min(1, p);
}
