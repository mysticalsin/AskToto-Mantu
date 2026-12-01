import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig({
  // Relative base: the packaged build is loaded over file:// inside AskToto's Intelligence window,
  // where absolute /assets/ paths would resolve to the filesystem root and 404.
  base: './',
  plugins: [react(), tailwindcss()],
  build: {
    reportCompressedSize: false,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler|react-router)/.test(id)) return 'vendor-react'
          if (/[\\/]node_modules[\\/]lucide-react[\\/]/.test(id)) return 'vendor-icons'
          if (/[\\/]node_modules[\\/](framer-motion|motion-dom|motion-utils)[\\/]/.test(id)) return 'vendor-motion'
          if (/[\\/]node_modules[\\/](vis-network|vis-data|vis-util|hammerjs)[\\/]/.test(id)) return 'vendor-graph'
          return undefined
        }
      }
    }
  }
})
