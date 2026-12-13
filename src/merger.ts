import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Decision, Match } from './types';

export interface MergeOptions {
  vaultA: string;
  vaultB: string;
  output: string;
  matches: Match[];
  decisions: Record<string, Decision>;
}

export interface MergeItem {
  matchId: string;
  decision: Decision;
  source?: 'A' | 'B';
  sourcePath?: string;
  outputPath?: string;
  status: 'COPIED' | 'SKIPPED' | 'BLOCKED' | 'ERROR';
  message?: string;
}

export interface MergeResult {
  output: string;
  total: number;
  copied: number;
  skipped: number;
  blocked: number;
  errors: number;
  items: MergeItem[];
}

function decisionKey(m: Match): string {
  return [
    m.type,
    m.a?.path ?? '',
    m.b?.path ?? ''
  ].join('|');
}

function normalizeRelativePath(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^(\.\.\/)+/g, '');
}

function uniquePath(
  outputRoot: string,
  relativePath: string,
  used: Set<string>,
  suffix: string
): string {
  const normalized = normalizeRelativePath(relativePath);

  if (!used.has(normalized.toLowerCase())) {
    used.add(normalized.toLowerCase());
    return normalized;
  }

  const parsed = path.posix.parse(normalized);

  let index = 1;

  while (true) {
    const candidate = path.posix.join(
      parsed.dir,
      `${parsed.name} (${suffix}${index > 1 ? ` ${index}` : ''})${parsed.ext}`
    );

    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }

    index++;
  }
}

async function ensureParent(
  outputRoot: string,
  relativePath: string
): Promise<void> {
  const target = path.join(outputRoot, ...relativePath.split('/'));
  await fs.mkdir(path.dirname(target), { recursive: true });
}

async function copyFile(
  sourceRoot: string,
  sourcePath: string,
  outputRoot: string,
  outputPath: string
): Promise<void> {
  const source = path.join(
    sourceRoot,
    ...normalizeRelativePath(sourcePath).split('/')
  );

  const target = path.join(
    outputRoot,
    ...normalizeRelativePath(outputPath).split('/')
  );

  await ensureParent(outputRoot, outputPath);
  await fs.copyFile(source, target);
}

async function outputExistsAndNonEmpty(
  output: string
): Promise<boolean> {
  try {
    const entries = await fs.readdir(output);
    return entries.length > 0;
  } catch {
    return false;
  }
}

function validateOutputPath(
  vaultA: string,
  vaultB: string,
  output: string
): void {
  const a = path.resolve(vaultA);
  const b = path.resolve(vaultB);
  const o = path.resolve(output);

  if (a === o) {
    throw new Error('Thư mục Vault kết quả không được trùng Vault A.');
  }

  if (b === o) {
    throw new Error('Thư mục Vault kết quả không được trùng Vault B.');
  }
}

export async function mergeVaults(
  options: MergeOptions
): Promise<MergeResult> {
  const {
    vaultA,
    vaultB,
    output,
    matches,
    decisions
  } = options;

  validateOutputPath(vaultA, vaultB, output);

  if (await outputExistsAndNonEmpty(output)) {
    throw new Error(
      'Thư mục Vault kết quả đã tồn tại và không rỗng. OVM không ghi đè dữ liệu.'
    );
  }

  await fs.mkdir(output, { recursive: true });

  const result: MergeResult = {
    output,
    total: matches.length,
    copied: 0,
    skipped: 0,
    blocked: 0,
    errors: 0,
    items: []
  };

  const usedPaths = new Set<string>();

  for (const match of matches) {
    const key = decisionKey(match);

    /*
     * Quyết định trong decisions.json là nguồn chính.
     * Nếu chưa có quyết định thì dùng decision hiện tại
     * của Match để hỗ trợ các trường hợp A_ONLY/B_ONLY
     * đã được scanner gán mặc định.
     */
    const decision =
      decisions[key] ??
      match.decision ??
      match.recommendation;

    const item: MergeItem = {
      matchId: match.id,
      decision,
      status: 'SKIPPED'
    };

    try {
      /*
       * REVIEW chưa được phép đi vào Merge.
       */
      if (decision === 'REVIEW') {
        item.status = 'BLOCKED';
        item.message = 'File vẫn đang ở trạng thái REVIEW.';
        result.blocked++;
        result.items.push(item);
        continue;
      }

      /*
       * MERGE là chức năng nâng cao.
       * 1.5.0 chưa tự động ghép nội dung.
       */
      if (decision === 'MERGE') {
        item.status = 'BLOCKED';
        item.message =
          'MERGE chưa được tự động thực hiện trong OVM 1.5.0.';
        result.blocked++;
        result.items.push(item);
        continue;
      }

      /*
       * SKIP: không đưa file vào Vault kết quả.
       */
      if (decision === 'SKIP') {
        item.status = 'SKIPPED';
        item.message = 'Theo quyết định SKIP.';
        result.skipped++;
        result.items.push(item);
        continue;
      }

      /*
       * KEEP_A
       */
      if (decision === 'KEEP_A') {
        if (!match.a) {
          item.status = 'ERROR';
          item.message = 'KEEP_A nhưng Match không có file A.';
          result.errors++;
          result.items.push(item);
          continue;
        }

        const outputPath = uniquePath(
          output,
          match.a.path,
          usedPaths,
          'B'
        );

        await copyFile(
          vaultA,
          match.a.path,
          output,
          outputPath
        );

        item.source = 'A';
        item.sourcePath = match.a.path;
        item.outputPath = outputPath;
        item.status = 'COPIED';

        result.copied++;
        result.items.push(item);
        continue;
      }

      /*
       * KEEP_B
       */
      if (decision === 'KEEP_B') {
        if (!match.b) {
          item.status = 'ERROR';
          item.message = 'KEEP_B nhưng Match không có file B.';
          result.errors++;
          result.items.push(item);
          continue;
        }

        const outputPath = uniquePath(
          output,
          match.b.path,
          usedPaths,
          'B'
        );

        await copyFile(
          vaultB,
          match.b.path,
          output,
          outputPath
        );

        item.source = 'B';
        item.sourcePath = match.b.path;
        item.outputPath = outputPath;
        item.status = 'COPIED';

        result.copied++;
        result.items.push(item);
        continue;
      }

      /*
       * KEEP_BOTH
       */
      if (decision === 'KEEP_BOTH') {
        if (!match.a && !match.b) {
          item.status = 'ERROR';
          item.message =
            'KEEP_BOTH nhưng Match không có file A hoặc B.';
          result.errors++;
          result.items.push(item);
          continue;
        }

        if (match.a) {
          const outputPathA = uniquePath(
            output,
            match.a.path,
            usedPaths,
            'A'
          );

          await copyFile(
            vaultA,
            match.a.path,
            output,
            outputPathA
          );

          result.copied++;

          result.items.push({
            matchId: match.id,
            decision,
            source: 'A',
            sourcePath: match.a.path,
            outputPath: outputPathA,
            status: 'COPIED'
          });
        }

        if (match.b) {
          const outputPathB = uniquePath(
            output,
            match.b.path,
            usedPaths,
            'B'
          );

          await copyFile(
            vaultB,
            match.b.path,
            output,
            outputPathB
          );

          result.copied++;

          result.items.push({
            matchId: match.id,
            decision,
            source: 'B',
            sourcePath: match.b.path,
            outputPath: outputPathB,
            status: 'COPIED'
          });
        }

        continue;
      }

      item.status = 'ERROR';
      item.message = `Decision không được hỗ trợ: ${decision}`;
      result.errors++;
      result.items.push(item);
    } catch (error) {
      item.status = 'ERROR';
      item.message =
        error instanceof Error
          ? error.message
          : String(error);

      result.errors++;
      result.items.push(item);
    }
  }

  return result;
}