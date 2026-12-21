import { readFileSync } from 'node:fs'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ command, mode, isPreview }) => {
  const env = loadEnv(mode, import.meta.dirname, 'MINA_AUDIO_')
  const cert = env.MINA_AUDIO_CERT
  const key = env.MINA_AUDIO_KEY
  const dev = command === 'serve' && !isPreview
  if (dev && !!cert !== !!key) throw new Error('请同时配置 MINA_AUDIO_CERT 和 MINA_AUDIO_KEY')
  const https = dev && cert && key ? { cert: readFileSync(cert), key: readFileSync(key) } : undefined
  return {
    base: './',
    worker: { format: 'es' },
    server: { port: 5177, strictPort: true, https },
    preview: { port: 4177, strictPort: true },
    optimizeDeps: { exclude: ['@eacsu/mina-audio', '@eacsu/mina-charts'] },
  }
})
