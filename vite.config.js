import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// クライアントサイドのみで完結するPDF結合ツール。
// pdfjs-dist の Worker はローカルバンドルを使う想定（担当2側で設定）。
export default defineConfig({
  base: '/PDF-con/',
  plugins: [react()],
  build: {
    outDir: 'dist',
  },
})
