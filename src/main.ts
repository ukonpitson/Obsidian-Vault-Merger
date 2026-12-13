import {
  App,
  ButtonComponent,
  Modal,
  Notice,
  Platform,
  Plugin,
  Setting
} from 'obsidian';

import { scanVault } from './scanner';
import { compare } from './compare';
import { exportVault } from './exporter';
import { validateVault } from './validator';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Decision, Match } from './types';
import { diffText, DiffRow } from './diff';
import { mergeVaults, MergeResult } from './merger';

const REVIEW_MAX_BYTES = 120 * 1024;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function basePath(app: App): string {
  return (app.vault.adapter as any).basePath as string;
}

/**
 * Tạo khóa ổn định cho một Match.
 *
 * Không sử dụng số thứ tự trong danh sách làm khóa,
 * vì thứ tự có thể thay đổi sau mỗi lần Scan.
 */
function decisionKey(m: Match): string {
  return [
    m.type ?? '',
    m.a?.path ?? '',
    m.b?.path ?? ''
  ].join('|');
}

class ReviewModal extends Modal {
  plugin: OVMPlugin;
  matches: Match[] = [];
  decisions: Record<string, Decision> = {};
  filter: 'ALL' | Decision = 'REVIEW';

  listEl!: HTMLElement;
  detailEl!: HTMLElement;
  rightEl!: HTMLElement;
  statsEl!: HTMLElement;
  selectedKey = '';

  constructor(app: App, plugin: OVMPlugin) {
    super(app);
    this.plugin = plugin;
  }

  onOpen() {
    const { contentEl } = this;

    // Điều chỉnh trực tiếp kích thước Modal của Obsidian.
    // Không phụ thuộc vào var(--dialog-width) trong styles.css.
    this.modalEl.style.width = '95vw';
    this.modalEl.style.maxWidth = '1600px';
    this.modalEl.style.minWidth = '1000px';

    contentEl.empty();
    contentEl.addClass('ovm-review-modal');

    contentEl.createEl('h2', {
      text: 'OVM — Review kết quả'
    });

    contentEl.createEl('p', {
      text: 'Bên trái là danh sách và quyết định nhanh. Chọn REVIEW để mở nội dung chi tiết ở bên phải.'
    });

    void this.loadAndRender();
  }

  private async loadAndRender() {
    try {
      this.matches = await this.plugin.loadScan();
      this.decisions = await this.plugin.loadDecisions();
      this.renderShell();
      this.renderList();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.contentEl.empty();
      this.contentEl.createEl('h2', { text: 'OVM — Review' });
      this.contentEl.createEl('p', { text: `Không thể tải Review: ${msg}` });
      new ButtonComponent(this.contentEl.createDiv({ cls: 'ovm-buttons' }))
        .setButtonText('Đóng').onClick(() => this.close());
      new Notice(`OVM Review lỗi: ${msg}`);
    }
  }

  private renderShell() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h2', { text: 'OVM — Review kết quả' });

    const toolbar = contentEl.createDiv({ cls: 'ovm-review-toolbar' });
    new Setting(toolbar)
      .setName('Hiển thị')
      .addDropdown(d => {
        d.addOption('REVIEW', 'Chưa quyết định (REVIEW)');
        d.addOption('KEEP_A', 'KEEP_A');
        d.addOption('KEEP_B', 'KEEP_B');
        d.addOption('KEEP_BOTH', 'KEEP_BOTH');
        d.addOption('MERGE', 'MERGE');
        d.addOption('SKIP', 'SKIP');
        d.addOption('ALL', 'Tất cả');
        d.setValue(this.filter);
        d.onChange(v => {
          this.filter = v as 'ALL' | Decision;
          this.renderList();
        });
      });

    const buttons = toolbar.createDiv({ cls: 'ovm-buttons' });
    new ButtonComponent(buttons).setButtonText('Lưu lại').setCta().onClick(async () => {
      try {
        await this.plugin.saveDecisions(this.decisions);
        new Notice('OVM: đã lưu decisions.json.');
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        new Notice(`OVM: lỗi lưu decisions.json: ${msg}`);
      }
    });
    new ButtonComponent(buttons).setButtonText('Đóng').onClick(() => this.close());

    this.statsEl = contentEl.createDiv({ cls: 'ovm-stats' });

    const split = contentEl.createDiv({ cls: 'ovm-review-split' });
    const left = split.createDiv({ cls: 'ovm-review-left' });
    left.createEl('h3', { text: 'Review Results' });
    this.listEl = left.createDiv({ cls: 'ovm-review-list' });

    const right = split.createDiv({ cls: 'ovm-review-right' });
    this.rightEl = right;
    right.createEl('h3', { text: 'Review chi tiết' });
    this.detailEl = right.createDiv({ cls: 'ovm-review-detail' });
    this.detailEl.createEl('p', {
      text: 'Chọn REVIEW ở bên trái để hiển thị nội dung hai file tại đây.'
    });
  }

  private renderList() {
    this.listEl.empty();
    const reviewable = this.matches.filter(m => {
      const current = this.decisions[decisionKey(m)] ?? m.decision ?? 'REVIEW';
      return this.filter === 'ALL' || current === this.filter;
    });
    this.renderStatsOnly();

    if (!reviewable.length) {
      this.listEl.createEl('p', {
        text: this.matches.length === 0
          ? 'Chưa có dữ liệu Scan. Hãy chạy Scan & Compare trước.'
          : 'Không còn mục REVIEW cần xử lý.'
      });
      return;
    }
    for (const m of reviewable) this.renderMatch(m);
  }

  private renderMatch(m: Match) {
    const key = decisionKey(m);
    const card = this.listEl.createDiv({ cls: 'ovm-review-card' });
    if (key === this.selectedKey) card.addClass('ovm-selected-card');

    const head = card.createDiv({ cls: 'ovm-review-head' });
    head.createEl('strong', { text: `${m.id} — ${m.type}` });
    if (typeof m.similarity === 'number') {
      head.createEl('span', {
        text: `${(m.similarity * 100).toFixed(1)}%`,
        cls: 'ovm-similarity'
      });
    }

    const paths = card.createDiv({ cls: 'ovm-review-paths' });
    paths.createDiv({ text: `A: ${m.a?.path ?? '—'}` });
    paths.createDiv({ text: `B: ${m.b?.path ?? '—'}` });

    const current = this.decisions[key] ?? m.decision ?? 'REVIEW';
    const status = card.createDiv({ cls: 'ovm-current-decision', text: `Quyết định: ${current}` });

    const row = card.createDiv({ cls: 'ovm-decision-buttons' });
    const decisions: Decision[] = ['KEEP_A', 'KEEP_B', 'KEEP_BOTH', 'MERGE', 'SKIP', 'REVIEW'];
    for (const d of decisions) {
      const button = new ButtonComponent(row).setButtonText(d);
      if (current === d) button.setClass('ovm-selected');
      button.onClick(async () => {
        if (d === 'REVIEW') {
          // Mở Review ngay lập tức, không phụ thuộc vào việc
          // ghi decisions.json thành công hay không.
          this.decisions[key] = d;
          status.setText(`Quyết định: ${d}`);

          row.querySelectorAll('button').forEach((el, index) => {
            el.toggleClass('ovm-selected', decisions[index] === d);
          });

          this.renderStatsOnly();
          this.showDetail(m, key);

          try {
            await this.plugin.saveDecision(key, d);
            new Notice(`OVM: ${m.id} → REVIEW`);
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            new Notice(
              `OVM: đã mở Review nhưng chưa lưu được quyết định: ${msg}`
            );
          }

          return;
        }

        try {
          await this.plugin.saveDecision(key, d);

          this.decisions[key] = d;
          status.setText(`Quyết định: ${d}`);

          row.querySelectorAll('button').forEach((el, index) => {
            el.toggleClass('ovm-selected', decisions[index] === d);
          });

          this.renderStatsOnly();

          // Khi đã chốt quyết định thì đóng panel bên phải.
          if (this.selectedKey === key) {
            this.hideDetail();
          }

          if (this.filter !== 'ALL' && this.filter !== d) {
            this.renderList();
          }

          new Notice(`OVM: ${m.id} → ${d}`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          new Notice(`OVM: không thể lưu quyết định: ${msg}`);
        }
      });

    // Chỉ nút REVIEW mở panel chi tiết. Nhấp vào vùng còn lại không mở
    // nội dung để tránh tải/hiển thị ngoài ý muốn.
    }
  }

  private hideDetail() {
    this.selectedKey = '';

    if (this.rightEl) {
      this.rightEl.addClass('ovm-review-right-hidden');
    }

    if (this.detailEl) {
      this.detailEl.empty();
      this.detailEl.createEl('p', {
        text: 'Chọn REVIEW ở bên trái để hiển thị nội dung hai file tại đây.'
      });
    }

    this.listEl?.querySelectorAll('.ovm-review-card').forEach(
      el => el.removeClass('ovm-selected-card')
    );
  }

  private showDetail(m: Match, key: string) {
    this.selectedKey = key;
    this.rightEl.removeClass('ovm-review-right-hidden');
    this.detailEl.empty();

    this.detailEl.createEl('div', {
      cls: 'ovm-detail-title',
      text: `${m.id} — ${m.type}`
    });

    if (typeof m.similarity === 'number') {
      this.detailEl.createEl('div', {
        cls: 'ovm-similarity',
        text: `Similarity ${(m.similarity * 100).toFixed(1)}%`
      });
    }

    const paths = this.detailEl.createDiv({
      cls: 'ovm-review-paths'
    });

    paths.createDiv({
      text: `A: ${m.a?.path ?? '—'}`
    });

    paths.createDiv({
      text: `B: ${m.b?.path ?? '—'}`
    });

    const previewGrid = this.detailEl.createDiv({
      cls: 'ovm-review-preview-grid'
    });

    const previewA = this.createPreviewPane(
      previewGrid,
      'Vault A',
      m.a?.path,
      m.a?.size,
      m.a?.mtimeMs
    );

    const previewB = this.createPreviewPane(
      previewGrid,
      'Vault B',
      m.b?.path,
      m.b?.size,
      m.b?.mtimeMs
    );

    const diffSection =
      this.detailEl.createDiv({
        cls: 'ovm-diff-loading',
        text: 'Đang tạo so sánh khác biệt...'
      });

    void Promise.all([
      this.loadPreview(
        previewA,
        this.plugin.lastVaultA,
        m.a?.path
      ),
      this.loadPreview(
        previewB,
        this.plugin.lastVaultB,
        m.b?.path
      )
    ]).then(([aResult, bResult]) => {
      diffSection.remove();

      const diffRows =
        diffText(
          aResult.text,
          bResult.text
        );

      this.renderDiff(
        this.detailEl,
        diffRows
      );
    });

    const current =
      this.decisions[key] ??
      m.decision ??
      'REVIEW';

    const row = this.detailEl.createDiv({
      cls: 'ovm-buttons ovm-detail-actions'
    });

    const decisions: Decision[] = [
      'KEEP_A',
      'KEEP_B',
      'KEEP_BOTH',
      'MERGE',
      'SKIP',
      'REVIEW'
    ];

    for (const d of decisions) {
      const button = new ButtonComponent(row)
        .setButtonText(d);

      if (current === d) {
        button.setClass('ovm-selected');
      }

      button.onClick(async () => {
        try {
          await this.plugin.saveDecision(
            key,
            d
          );

          this.decisions[key] = d;

          this.renderStatsOnly();

          this.detailEl
            .querySelectorAll('button')
            .forEach((el, index) => {
              el.toggleClass(
                'ovm-selected',
                decisions[index] === d
              );
            });

          if (d === 'REVIEW') {
            this.showDetail(m, key);
          } else {
            this.hideDetail();

            if (
              this.filter !== 'ALL' &&
              this.filter !== d
            ) {
              this.renderList();
            }
          }

          new Notice(
            `OVM: ${m.id} → ${d}`
          );
        } catch (e) {
          const msg =
            e instanceof Error
              ? e.message
              : String(e);

          new Notice(
            `OVM: không thể lưu quyết định: ${msg}`
          );
        }
      });
    }
  }

  private createPreviewPane(
    parent: HTMLElement,
    label: string,
    filePath?: string,
    size?: number,
    mtimeMs?: number
  ) {
    const pane = parent.createDiv({
      cls: 'ovm-review-preview'
    });

    const header = pane.createDiv({
      cls: 'ovm-preview-header'
    });

    header.createEl('strong', {
      text: label
    });

    if (filePath) {
      header.createSpan({
        text: ` · ${formatBytes(size ?? 0)}`,
        cls: 'ovm-preview-meta'
      });
    }

    if (mtimeMs) {
      header.createSpan({
        text: ` · ${new Date(mtimeMs).toLocaleString()}`,
        cls: 'ovm-preview-meta'
      });
    }

    pane.createDiv({
      cls: 'ovm-preview-path',
      text: filePath ?? 'Không có file'
    });

    const body = pane.createDiv({
      cls: 'ovm-preview-content'
    });

    body.setText(
      filePath
        ? 'Đang đọc nội dung...'
        : '— Không có file ở phía này —'
    );

    return {
      pane,
      body
    };
  }

  private async loadPreview(
    preview: {
      pane: HTMLElement;
      body: HTMLElement;
    },
    root: string,
    filePath?: string
  ): Promise<{
    text: string;
    bytes: number;
    truncated: boolean;
  }> {
    if (!filePath) {
      return {
        text: '',
        bytes: 0,
        truncated: false
      };
    }

    if (!root) {
      preview.body.setText(
        'Chưa xác định được đường dẫn Vault.'
      );

      return {
        text: '',
        bytes: 0,
        truncated: false
      };
    }

    try {
      const result =
        await this.plugin.readVaultFile(
          root,
          filePath
        );

      preview.body.setText(result.text);

      if (result.truncated) {
        const note =
          preview.pane.createDiv({
            cls: 'ovm-preview-note',
            text:
              `Đã giới hạn ${formatBytes(REVIEW_MAX_BYTES)} ` +
              `để tránh quá tải UI.`
          });

        note.setAttr(
          'title',
          `File thực tế: ${formatBytes(result.bytes)}`
        );
      }

      return result;
    } catch (e) {
      const msg =
        e instanceof Error
          ? e.message
          : String(e);

      preview.body.setText(
        `Không thể đọc file: ${msg}`
      );

      return {
        text: '',
        bytes: 0,
        truncated: false
      };
    }
  }

  private renderDiff(parent: HTMLElement, rows: DiffRow[]) {
    const section = parent.createDiv({ cls: 'ovm-diff-section' });

    section.createEl('h4', { text: 'So sánh khác biệt' });

    const stats = {
      same: 0,
      removed: 0,
      added: 0,
      changed: 0
    };

    for (const row of rows) {
      stats[row.kind]++;
    }

    section.createDiv({
      cls: 'ovm-diff-summary',
      text:
        `Giống nhau: ${stats.same} dòng · ` +
        `Thay đổi: ${stats.changed} · ` +
        `A chỉ có: ${stats.removed} · ` +
        `B chỉ có: ${stats.added}`
    });

    const table = section.createDiv({
      cls: 'ovm-diff-table'
    });

    const header = table.createDiv({
      cls: 'ovm-diff-row ovm-diff-header'
    });

    const headerA = header.createDiv({
      text: 'Vault A'
    });

    const headerB = header.createDiv({
      text: 'Vault B'
    });

    headerA.style.userSelect = 'none';
    headerB.style.userSelect = 'none';

    for (const row of rows) {
      const line = table.createDiv({
        cls: `ovm-diff-row ovm-diff-${row.kind}`
      });

      const left = line.createDiv({
        cls: 'ovm-diff-cell'
      });

      const right = line.createDiv({
        cls: 'ovm-diff-cell'
      });

      /*
       * Cho phép người dùng:
       * - dùng chuột bôi đen
       * - Ctrl+C để copy
       * - đối chiếu trực tiếp với file gốc
       */
      left.style.userSelect = 'text';
      right.style.userSelect = 'text';

      left.style.cursor = 'text';
      right.style.cursor = 'text';

      /*
       * Giữ nguyên xuống dòng và khoảng trắng trong Markdown.
       */
      left.style.whiteSpace = 'pre-wrap';
      right.style.whiteSpace = 'pre-wrap';

      /*
       * Cho phép chọn nội dung ngay cả khi vùng Diff
       * có các CSS khác của Obsidian tác động.
       */
      left.style.webkitUserSelect = 'text';
      right.style.webkitUserSelect = 'text';

      left.setText(row.a ?? '');
      right.setText(row.b ?? '');
    }
  }

  private renderStatsOnly() {
    if (!this.statsEl) return;
    const counts: Record<string, number> = { KEEP_A: 0, KEEP_B: 0, KEEP_BOTH: 0, MERGE: 0, SKIP: 0, REVIEW: 0 };
    for (const m of this.matches) {
      const decision = this.decisions[decisionKey(m)] ?? m.decision ?? 'REVIEW';
      if (counts[decision] !== undefined) counts[decision]++;
    }
    this.statsEl.setText(
      `Tổng ${this.matches.length} | KEEP_A ${counts.KEEP_A} | KEEP_B ${counts.KEEP_B} | ` +
      `KEEP_BOTH ${counts.KEEP_BOTH} | MERGE ${counts.MERGE} | SKIP ${counts.SKIP} | REVIEW ${counts.REVIEW}`
    );
  }

  onClose() { this.contentEl.empty(); }
}

class DashboardModal extends Modal {
  plugin: OVMPlugin;

  vaultA = '';
  vaultB = '';
  vaultOutput = '';

  statusEl!: HTMLElement;

  constructor(
    app: App,
    plugin: OVMPlugin
  ) {
    super(app);
    this.plugin = plugin;
  }

  onOpen() {
    const { contentEl } = this;

    contentEl.empty();

    contentEl.createEl('h2', {
      text: 'OVM — Obsidian Vault Merger'
    });

    contentEl.createEl('p', {
      text:
        'Quét, review và quản lý kết quả. OVM không sửa Vault nguồn.'
    });

    new Setting(contentEl)
      .setName('Vault A')
      .setDesc(
        'Đường dẫn đầy đủ đến Vault A'
      )
      .addText(t => {
        t.setPlaceholder(
          'D:\\Obsidian\\Vault-A'
        );

        t.setValue(
          this.plugin.lastVaultA
        );

        t.onChange(v => {
          this.vaultA = v.trim();
        });

        this.vaultA =
          this.plugin.lastVaultA;
      });

    new Setting(contentEl)
      .setName('Vault B')
      .setDesc(
        'Đường dẫn đầy đủ đến Vault B'
      )
      .addText(t => {
        t.setPlaceholder(
          'D:\\Obsidian\\Vault-B'
        );

        t.setValue(
          this.plugin.lastVaultB
        );

        t.onChange(v => {
          this.vaultB = v.trim();
        });

        this.vaultB =
          this.plugin.lastVaultB;
      });

    const buttons = contentEl.createDiv({
      cls: 'ovm-buttons'
    });

    new Setting(contentEl)
      .setName('Vault kết quả')
      .setDesc(
        'Đường dẫn đầy đủ đến Vault C. OVM sẽ tạo Vault mới và không sửa Vault A/B.'
      )
      .addText(t => {
        t.setPlaceholder(
          'D:\\Obsidian\\Vault-Merged'
        );

        t.setValue(this.vaultOutput);

        t.onChange(v => {
          this.vaultOutput = v.trim();
        });
      });

    new ButtonComponent(buttons)
      .setButtonText('Scan & Compare')
      .setCta()
      .onClick(async () => {
        await this.runScan();
      });

    new ButtonComponent(buttons)
      .setButtonText('Review kết quả')
      .onClick(() => {
        new Notice('OVM: đang mở Review...');

        const modal =
          new ReviewModal(
            this.app,
            this.plugin
          );

        modal.open();
      });

    new ButtonComponent(buttons)
      .setButtonText('Tạo Vault kết quả')
      .setCta()
      .onClick(async () => {
        await this.runMerge();
      });

    new ButtonComponent(buttons)
      .setButtonText('Close')
      .onClick(() => this.close());

    this.statusEl =
      contentEl.createEl('div', {
        cls: 'ovm-status'
      });
  }

  async runScan() {
    const a = this.vaultA.trim();
    const b = this.vaultB.trim();

    if (!a || !b) {
      new Notice(
        'Vui lòng nhập đầy đủ Vault A và Vault B.'
      );
      return;
    }

    if (
      path.resolve(a) ===
      path.resolve(b)
    ) {
      new Notice(
        'Vault A và Vault B phải là hai Vault khác nhau.'
      );
      return;
    }

    this.statusEl.setText(
      'Đang quét và so sánh...'
    );

    try {
      const [sa, sb] =
        await Promise.all([
          scanVault(a),
          scanVault(b)
        ]);

      const matches =
        compare(sa, sb);

      /*
       * Một Scan mới tạo ra một tập Match mới.
       * Xóa decisions cũ để tránh áp nhầm quyết định
       * của Scan trước.
       */
      await this.plugin.saveScan(
        matches
      );

      this.plugin.lastVaultA = a;
      this.plugin.lastVaultB = b;

      await this.plugin.saveSettings();

      this.statusEl.setText(
        `Hoàn tất: A ${sa.length} file; ` +
        `B ${sb.length} file; ` +
        `${matches.length} mục.\n` +
        `Kết quả: .ovm/last-scan.json\n` +
        `Quyết định mới: .ovm/decisions.json`
      );

      new Notice(
        'OVM: đã hoàn tất Scan & Compare.'
      );
    } catch (e) {
      const msg =
        e instanceof Error
          ? e.message
          : String(e);

      this.statusEl.setText(
        `Lỗi: ${msg}`
      );

      new Notice(
        `OVM lỗi: ${msg}`
      );
    }
  }

  async runMerge() {
    const a = this.vaultA.trim();
    const b = this.vaultB.trim();
    const output = this.vaultOutput.trim();

    if (!a || !b || !output) {
      new Notice(
        'Vui lòng nhập Vault A, Vault B và Vault kết quả.'
      );
      return;
    }

    const resolvedA = path.resolve(a);
    const resolvedB = path.resolve(b);
    const resolvedOutput = path.resolve(output);

    if (resolvedA === resolvedB) {
      new Notice(
        'Vault A và Vault B phải là hai Vault khác nhau.'
      );
      return;
    }

    if (
      resolvedOutput === resolvedA ||
      resolvedOutput === resolvedB
    ) {
      new Notice(
        'Vault kết quả phải là một thư mục khác Vault A và Vault B.'
      );
      return;
    }

    this.statusEl.setText(
      'Đang tạo Vault kết quả...'
    );

    try {
      const matches =
        await this.plugin.loadScan();

      if (!matches.length) {
        throw new Error(
          'Chưa có dữ liệu Scan. Hãy chạy Scan & Compare trước.'
        );
      }

      const decisions =
        await this.plugin.loadDecisions();

      /*
       * Kiểm tra còn mục REVIEW hay không.
       * Không cho phép tạo Vault kết quả khi vẫn còn
       * quyết định chưa được người dùng xác nhận.
       */
      const pendingReview = matches.filter(m => {
        const decision =
          decisions[decisionKey(m)] ??
          m.decision ??
          'REVIEW';

        return decision === 'REVIEW';
      });

      if (pendingReview.length > 0) {
        throw new Error(
          `Còn ${pendingReview.length} mục chưa quyết định. ` +
          `Hãy hoàn tất Review trước khi Merge.`
        );
      }

      const result: MergeResult =
        await mergeVaults({
          vaultA: resolvedA,
          vaultB: resolvedB,
          output: resolvedOutput,
          matches,
          decisions
        });

      await this.plugin.saveMergeLog(result);

      const summary =
        `Đã tạo Vault kết quả.\n\n` +
        `Vault C: ${resolvedOutput}\n` +
        `Tổng mục: ${result.total}\n` +
        `Đã copy: ${result.copied}\n` +
        `Bỏ qua: ${result.skipped}\n` +
        `Blocked: ${result.blocked}\n` +
        `Lỗi: ${result.errors}\n\n` +
        `Log: .ovm/merge-log.json`;

      this.statusEl.setText(summary);

      if (result.errors > 0 || result.blocked > 0) {
        new Notice(
          `OVM: Merge hoàn tất nhưng còn ${result.errors} lỗi và ${result.blocked} mục Blocked.`
        );
      } else {
        new Notice(
          'OVM: đã tạo Vault kết quả thành công.'
        );
      }
    } catch (e) {
      const msg =
        e instanceof Error
          ? e.message
          : String(e);

      this.statusEl.setText(
        `Merge lỗi:\n${msg}`
      );

      new Notice(
        `OVM Merge lỗi: ${msg}`
      );
    }
  }

  onClose() {
    this.contentEl.empty();
  }
}

interface OVMSettings {
  lastVaultA: string;
  lastVaultB: string;
}

const DEFAULT_SETTINGS: OVMSettings = {
  lastVaultA: '',
  lastVaultB: ''
};

export default class OVMPlugin
  extends Plugin {

  ovmSettings!: OVMSettings;

  lastVaultA = '';
  lastVaultB = '';

  async onload() {
    if (!Platform.isDesktopApp) {
      new Notice(
        'OVM chỉ hỗ trợ Obsidian Desktop.'
      );
      return;
    }

    this.ovmSettings =
      Object.assign(
        {},
        DEFAULT_SETTINGS,
        await this.loadData()
      );

    this.lastVaultA =
      this.ovmSettings.lastVaultA;

    this.lastVaultB =
      this.ovmSettings.lastVaultB;

    this.addCommand({
      id: 'open-dashboard',
      name: 'OVM: Open dashboard',
      callback: () =>
        new DashboardModal(
          this.app,
          this
        ).open()
    });

    this.addCommand({
      id: 'review-results',
      name: 'OVM: Review results',
      callback: () =>
        new ReviewModal(
          this.app,
          this
        ).open()
    });

    this.addRibbonIcon(
      'git-merge',
      'OVM',
      () =>
        new DashboardModal(
          this.app,
          this
        ).open()
    );
  }

  async saveSettings() {
    this.ovmSettings.lastVaultA =
      this.lastVaultA;

    this.ovmSettings.lastVaultB =
      this.lastVaultB;

    await this.saveData(
      this.ovmSettings
    );
  }

  async saveScan(
    matches: Match[]
  ) {
    const base =
      basePath(this.app);

    const ovmDir =
      path.join(base, '.ovm');

    await fs.mkdir(
      ovmDir,
      { recursive: true }
    );

    await fs.writeFile(
      path.join(
        ovmDir,
        'last-scan.json'
      ),
      JSON.stringify(
        matches,
        null,
        2
      ),
      'utf8'
    );

    /*
     * Scan mới → quyết định cũ không còn
     * được sử dụng.
     */
    await this.saveDecisions({});
  }

  async saveMergeLog(result: MergeResult) {
    const base =
      basePath(this.app);

    const ovmDir =
      path.join(base, '.ovm');

    await fs.mkdir(
      ovmDir,
      { recursive: true }
    );

    await fs.writeFile(
      path.join(
        ovmDir,
        'merge-log.json'
      ),
      JSON.stringify(
        result,
        null,
        2
      ),
      'utf8'
    );
  }

  async readVaultFile(
    root: string,
    relativePath: string
  ): Promise<{ text: string; bytes: number; truncated: boolean }> {
    const fullPath = path.resolve(root, relativePath);
    const resolvedRoot = path.resolve(root);
    const relative = path.relative(resolvedRoot, fullPath);

    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('Đường dẫn file không hợp lệ.');
    }

    const buffer = await fs.readFile(fullPath);
    const truncated = buffer.byteLength > REVIEW_MAX_BYTES;
    const view = truncated
      ? buffer.subarray(0, REVIEW_MAX_BYTES)
      : buffer;

    return {
      text: view.toString('utf8'),
      bytes: buffer.byteLength,
      truncated
    };
  }

  async loadScan(): Promise<Match[]> {
    const base =
      basePath(this.app);

    try {
      const raw =
        await fs.readFile(
          path.join(
            base,
            '.ovm',
            'last-scan.json'
          ),
          'utf8'
        );

      const parsed =
        JSON.parse(raw);

      return Array.isArray(parsed)
        ? parsed as Match[]
        : [];
    } catch {
      return [];
    }
  }

  async saveDecisions(
    decisions: Record<string, Decision>
  ) {
    const base =
      basePath(this.app);

    const ovmDir =
      path.join(base, '.ovm');

    await fs.mkdir(
      ovmDir,
      { recursive: true }
    );

    const target =
      path.join(
        ovmDir,
        'decisions.json'
      );

    const temp =
      path.join(
        ovmDir,
        'decisions.tmp.json'
      );

    /*
     * Ghi file tạm trước rồi thay thế file chính.
     * Giảm nguy cơ decisions.json bị rỗng
     * nếu Obsidian/Windows bị gián đoạn lúc ghi.
     */
    await fs.writeFile(
      temp,
      JSON.stringify(
        decisions,
        null,
        2
      ),
      'utf8'
    );

    try {
      await fs.rename(temp, target);
    } catch (e) {
      const code = e && typeof e === 'object' && 'code' in e
        ? String((e as { code?: unknown }).code)
        : '';

      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'ENOTEMPTY') {
        throw e;
      }

      await fs.rm(target, { force: true });
      await fs.rename(temp, target);
    }
  }

  async saveDecision(
    key: string,
    decision: Decision
  ) {
    const decisions =
      await this.loadDecisions();

    decisions[key] = decision;

    await this.saveDecisions(
      decisions
    );
  }

  async loadDecisions(): Promise<
    Record<string, Decision>
  > {
    const base =
      basePath(this.app);

    try {
      const raw =
        await fs.readFile(
          path.join(
            base,
            '.ovm',
            'decisions.json'
          ),
          'utf8'
        );

      const parsed =
        JSON.parse(raw);

      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed)
      ) {
        return parsed as Record<
          string,
          Decision
        >;
      }

      return {};
    } catch {
      return {};
    }
  }
}