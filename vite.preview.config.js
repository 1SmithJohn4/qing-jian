import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// 单文件预览版：JS/CSS（含 pdf.js worker）全部内联进一个 HTML，双击即可打开查阅
export default defineConfig({
  base: './',
  plugins: [viteSingleFile()],
  build: { outDir: 'preview-dist', chunkSizeWarningLimit: 4000 },
});
