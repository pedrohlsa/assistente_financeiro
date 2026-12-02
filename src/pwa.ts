// Site e app instalado no iPhone ("Adicionar à Tela de Início"): registra o
// service worker que deixa o app abrir sem internet (gerado no build por
// scripts/build-sw.mjs) e pede ao navegador para não apagar os dados sozinho.
// No APK nada disso roda: o Capacitor já carrega tudo de dentro do app.
import { Capacitor } from '@capacitor/core'

export function setupWebApp(): void {
  if (Capacitor.isNativePlatform() || !import.meta.env.PROD) return
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => { /* sem service worker o app segue online */ })
    })
  }
  // Os dados moram no localStorage deste aparelho: "persistente" impede o
  // navegador de apagá-los para liberar espaço.
  navigator.storage?.persist?.().catch(() => undefined)
}

/** Aberto como app instalado na tela de início (não numa aba do navegador). */
export const isInstalledWebApp = (): boolean =>
  !Capacitor.isNativePlatform() && (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true)
