import { defineConfig } from 'vite';

// Relative paths, so the page works under github.io/battlesim/ and locally.
export default defineConfig({ base: './', build: { target: 'es2023' } });
