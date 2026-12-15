import { defineConfig } from 'vite';

// base './' 使构建产物可被 Electron(file://) 与 Capacitor 直接加载
export default defineConfig({
  base: './',
  build: { outDir: 'dist', chunkSizeWarningLimit: 1600 },
});
