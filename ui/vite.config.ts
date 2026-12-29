import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

function renameIndexToAppHtml(): Plugin {
  return {
    name: 'rename-index-to-app-html',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const indexHtml = bundle['index.html'];
      if (indexHtml) {
        indexHtml.fileName = 'app.html';
        bundle['app.html'] = indexHtml;
        delete bundle['index.html'];
      }
    },
  };
}

export default defineConfig({
  plugins: [viteSingleFile(), renameIndexToAppHtml()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    minify: 'esbuild',
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    sourcemap: false,
  },
});
