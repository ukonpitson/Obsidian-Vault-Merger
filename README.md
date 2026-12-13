# OVM 1.3.3 — Obsidian Vault Merger

OVM là plugin Obsidian Desktop hỗ trợ quét, so sánh và review hai Vault mà không sửa Vault nguồn.

## V1.3.3
- Review hiển thị song song nội dung thực tế của file A/B.
- Đọc lại file trực tiếp từ hai Vault theo đường dẫn đã lưu khi Scan.
- Giới hạn preview 120 KB/file để tránh UI bị treo với file lớn.
- Hiển thị kích thước và thời gian sửa file.
- Cập nhật quyết định và thống kê ngay trên UI, không cần dựng lại toàn bộ danh sách.

## V1.3.0
- Scan & Compare tạo `.ovm/last-scan.json`.
- Review kết quả ngay trong Obsidian.
- Quyết định: KEEP_A, KEEP_B, KEEP_BOTH, MERGE, SKIP, REVIEW.
- Tự lưu `.ovm/decisions.json`.
- Có lệnh `OVM: Review results`.
- Dùng `esbuild 0.28.x` và `tslib`.

## Build Windows
```powershell
npm install
npm run typecheck
npm run build
```
Sau khi build, copy `main.js`, `manifest.json`, `styles.css` vào thư mục plugin OVM trong Vault.

OVM chỉ hỗ trợ Obsidian Desktop và không sửa Vault A/B.


## Review UI 1.3.3
Review đọc trực tiếp nội dung file từ hai Vault theo `lastVaultA` và `lastVaultB` đã lưu sau Scan & Compare. Mỗi Match hiển thị song song Vault A/Vault B, đường dẫn, kích thước, thời gian sửa và nội dung preview. File lớn được giới hạn 120 KB trong UI.

## Cài nhanh bản đã build
Có thể copy trực tiếp `main.js`, `manifest.json`, `styles.css` và các file `.js` đi kèm ở thư mục plugin. Không cần build lại nếu dùng bộ phát hành đã đóng gói.

## Build từ source
```powershell
npm install
npm run typecheck
npm run build
```
