export type DiffKind = 'same' | 'removed' | 'added' | 'changed';

export interface DiffRow {
  kind: DiffKind;
  a?: string;
  b?: string;
}

/**
 * Diff theo dòng.
 *
 * Thiết kế cho Review UI:
 * - Không sử dụng thư viện bên ngoài.
 * - Chỉ xử lý nội dung đã được giới hạn bởi REVIEW_MAX_BYTES.
 * - Dùng LCS khi số dòng không quá lớn.
 * - Với file quá nhiều dòng, dùng fallback theo block để tránh
 *   làm UI/CPU tăng đột biến.
 */

const MAX_LCS_LINES = 2500;

function splitLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
}

function buildLcsTable(
  a: string[],
  b: string[]
): Uint16Array[] {
  const rows = a.length + 1;
  const cols = b.length + 1;

  const table: Uint16Array[] = [];

  for (let i = 0; i < rows; i++) {
    table.push(new Uint16Array(cols));
  }

  for (let i = a.length - 1; i >= 0; i--) {
    const row = table[i];
    const next = table[i + 1];

    for (let j = b.length - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        row[j] = next[j + 1] + 1;
      } else {
        row[j] = Math.max(
          next[j],
          row[j + 1]
        );
      }
    }
  }

  return table;
}

function lcsDiff(
  a: string[],
  b: string[]
): DiffRow[] {
  const table = buildLcsTable(a, b);
  const rows: DiffRow[] = [];

  let i = 0;
  let j = 0;

  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      rows.push({
        kind: 'same',
        a: a[i],
        b: b[j]
      });

      i++;
      j++;
      continue;
    }

    if (table[i + 1][j] >= table[i][j + 1]) {
      rows.push({
        kind: 'removed',
        a: a[i]
      });

      i++;
    } else {
      rows.push({
        kind: 'added',
        b: b[j]
      });

      j++;
    }
  }

  while (i < a.length) {
    rows.push({
      kind: 'removed',
      a: a[i]
    });

    i++;
  }

  while (j < b.length) {
    rows.push({
      kind: 'added',
      b: b[j]
    });

    j++;
  }

  return rows;
}

/**
 * Ghép một dòng removed ngay trước added thành changed.
 *
 * Ví dụ:
 * A: hello world
 * B: hello OVM
 *
 * sẽ hiển thị là CHANGED thay vì một dòng removed + một dòng added
 * độc lập.
 */
function normalizeChangedRows(
  rows: DiffRow[]
): DiffRow[] {
  const result: DiffRow[] = [];

  let i = 0;

  while (i < rows.length) {
    const current = rows[i];
    const next = rows[i + 1];

    if (
      current.kind === 'removed' &&
      next?.kind === 'added'
    ) {
      result.push({
        kind: 'changed',
        a: current.a,
        b: next.b
      });

      i += 2;
      continue;
    }

    result.push(current);
    i++;
  }

  return result;
}

/**
 * Fallback dành cho file có quá nhiều dòng.
 *
 * Tìm phần đầu và cuối giống nhau, phần giữa được coi là
 * một vùng thay đổi. Cách này đảm bảo Review UI không bị
 * khóa bởi bảng LCS quá lớn.
 */
function fallbackDiff(
  a: string[],
  b: string[]
): DiffRow[] {
  let prefix = 0;

  while (
    prefix < a.length &&
    prefix < b.length &&
    a[prefix] === b[prefix]
  ) {
    prefix++;
  }

  let suffix = 0;

  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] ===
      b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const result: DiffRow[] = [];

  for (let i = 0; i < prefix; i++) {
    result.push({
      kind: 'same',
      a: a[i],
      b: b[i]
    });
  }

  const aEnd = a.length - suffix;
  const bEnd = b.length - suffix;

  const changedA = a.slice(prefix, aEnd);
  const changedB = b.slice(prefix, bEnd);

  const common = Math.min(
    changedA.length,
    changedB.length
  );

  for (let i = 0; i < common; i++) {
    result.push({
      kind: 'changed',
      a: changedA[i],
      b: changedB[i]
    });
  }

  for (let i = common; i < changedA.length; i++) {
    result.push({
      kind: 'removed',
      a: changedA[i]
    });
  }

  for (let i = common; i < changedB.length; i++) {
    result.push({
      kind: 'added',
      b: changedB[i]
    });
  }

  for (let i = 0; i < suffix; i++) {
    const ai = a.length - suffix + i;
    const bi = b.length - suffix + i;

    result.push({
      kind: 'same',
      a: a[ai],
      b: b[bi]
    });
  }

  return result;
}

export function diffText(
  aText: string,
  bText: string
): DiffRow[] {
  const a = splitLines(aText);
  const b = splitLines(bText);

  if (
    a.length <= MAX_LCS_LINES &&
    b.length <= MAX_LCS_LINES
  ) {
    return normalizeChangedRows(
      lcsDiff(a, b)
    );
  }

  return fallbackDiff(a, b);
}