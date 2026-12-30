interface DiffLine {
  kind: 'same' | 'add' | 'del';
  text: string;
}

/* Bound both the LCS table and the number of rows mounted in a dialog. */
export function computeLineDiff(original: string, modified: string): DiffLine[] | null {
  const before = original.replace(/\r\n/g, '\n');
  const after = modified.replace(/\r\n/g, '\n');
  if (before === after) return [];
  function tooManyLines(text: string) {
    let lines = 1;
    for (let i = 0; i < text.length; i++) if (text[i] === '\n' && ++lines > 2400) return true;
    return false;
  }
  if (tooManyLines(before) || tooManyLines(after)) return null;
  const a = before.split('\n'),
    b = after.split('\n');
  const m = a.length,
    n = b.length;
  if (m * n > 1500000) return null;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      result.push({ kind: 'same', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ kind: 'del', text: a[i] });
      i++;
    } else {
      result.push({ kind: 'add', text: b[j] });
      j++;
    }
  }
  while (i < m) result.push({ kind: 'del', text: a[i++] });
  while (j < n) result.push({ kind: 'add', text: b[j++] });
  return result;
}
