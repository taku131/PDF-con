import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// クライアントサイドのみで完結するPDF結合ツール。
// pdfjs-dist の Worker はローカルバンドルを使う想定（担当2側で設定）。
export default defineConfig({
  base: '/PDF-con/',
  plugins: [react()],
  // ポート5185は ~/.claude/local-ports.md でこのプロジェクト専用に割り当て済み。
  // strictPortで固定し、他プロジェクトのdevサーバーと衝突しても黙って
  // 別ポートに逃げず、エラーで気づけるようにする。
  server: {
    port: 5185,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
  },
})
