import React, { useEffect } from 'react'
import { HashRouter, Navigate, Route, Routes, useLocation, useNavigationType } from 'react-router-dom'
import { StoreProvider, useStore } from './store/store'
import { isBusiness, isDriver } from './services/profile'
import { syncNotifications } from './services/notifications'
import { ToastProvider } from './components/ui'
import { BottomNav, Fab } from './components/nav'
import Home from './screens/Home'
import Onboarding from './screens/Onboarding'

// Só a Home entra no arquivo inicial: o resto é baixado logo depois da
// primeira tela, em segundo plano (`prefetchScreens`). O app abre mais rápido
// e, quando o usuário troca de aba, a tela já está pronta — o Suspense quase
// nunca aparece.
const screens = {
  transactions: () => import('./screens/Transactions'),
  chat: () => import('./screens/Chat'),
  goals: () => import('./screens/Goals'),
  more: () => import('./screens/More'),
  analytics: () => import('./screens/Analytics'),
  vehicle: () => import('./screens/Vehicle'),
  ride: () => import('./screens/RideAnalyzer'),
  planning: () => import('./screens/Planning'),
  cards: () => import('./screens/Cards'),
  settings: () => import('./screens/Settings'),
  agenda: () => import('./screens/BusinessAgenda'),
  debts: () => import('./screens/Debts'),
  properties: () => import('./screens/Properties'),
  investments: () => import('./screens/Investments'),
}
const Transactions = React.lazy(screens.transactions)
const Chat = React.lazy(screens.chat)
const Goals = React.lazy(screens.goals)
const More = React.lazy(screens.more)
const Analytics = React.lazy(screens.analytics)
const VehicleScreen = React.lazy(screens.vehicle)
const RideAnalyzer = React.lazy(screens.ride)
const Planning = React.lazy(screens.planning)
const Cards = React.lazy(screens.cards)
const SettingsScreen = React.lazy(screens.settings)
const BusinessAgenda = React.lazy(screens.agenda)
const DebtsScreen = React.lazy(screens.debts)
const PropertiesScreen = React.lazy(screens.properties)
const InvestmentsScreen = React.lazy(screens.investments)

let prefetched = false
/** Baixa as telas quando o aparelho estiver ocioso, depois da primeira pintura. */
function prefetchScreens() {
  if (prefetched) return
  prefetched = true
  const run = () => { for (const load of Object.values(screens)) load().catch(() => { prefetched = false }) }
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback
  if (idle) idle(run, { timeout: 2000 })
  else window.setTimeout(run, 600)
}

/** Enquanto uma tela ainda não chegou: o esqueleto do cabeçalho, sem piscar a página inteira. */
function ScreenFallback() {
  return <div className="screen-fallback" aria-busy="true" aria-label="Carregando"><div className="skeleton-line wide" /><div className="skeleton-card" /><div className="skeleton-card" /></div>
}

/**
 * Aviso de que o aparelho parou de guardar.
 *
 * Fica acima de tudo e não some sozinho: enquanto a gravação estiver falhando,
 * cada registro novo é perdido ao fechar o app. Um app offline-first de
 * dinheiro que para de salvar em silêncio faz o usuário trabalhar o dia
 * inteiro registrando no vazio.
 */
function StorageWarning() {
  const { storageError } = useStore()
  if (!storageError) return null
  return (
    <div className="storage-warning" role="alert">
      <strong>Atenção:</strong> {storageError}
    </div>
  )
}

const Preview = import.meta.env.DEV ? React.lazy(()=>import('./screens/ComponentPreview')) : null

function Shell() {
  const location=useLocation()
  const { state } = useStore()

  useEffect(() => {
    document.documentElement.dataset.theme = state.settings.theme === 'dark' ? 'dark' : 'light'
    // A barra do sistema (Android e app instalado no iPhone) acompanha o tema.
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', state.settings.theme === 'dark' ? '#141b18' : '#F7F5F0')
  }, [state.settings.theme])

  useEffect(() => { if (state.settings.onboarded) prefetchScreens() }, [state.settings.onboarded])

  // Tela nova começa do topo; voltar (POP) mantém onde o usuário estava. Sem
  // isso, quem rolava a Home e tocava em Planejamento caía no meio da página.
  const navType = useNavigationType()
  useEffect(() => { if (navType !== 'POP') window.scrollTo(0, 0) }, [location.pathname, navType])

  // Reagenda as notificações de contas/entradas quando algo relevante muda.
  useEffect(() => {
    if (state.settings.onboarded) syncNotifications(state)
  }, [state.recurring, state.businessAppointments, state.investments, state.settings.notifications, state.settings.onboarded])

  if (Preview && location.pathname==='/dev/componentes') return <React.Suspense fallback={null}><Preview/></React.Suspense>

  if (!state.settings.onboarded) return <><StorageWarning /><Onboarding /></>

  // Rotas exclusivas de motorista: acesso direto por outro perfil volta pra Home.
  const driverMode = isDriver(state.settings)

  return (
    <>
      <StorageWarning />
      <div className="app-shell">
        <React.Suspense fallback={<ScreenFallback />}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/movimentacoes" element={<Transactions />} />
          <Route path="/assistente" element={<Chat />} />
          <Route path="/agenda" element={isBusiness(state.settings) ? <BusinessAgenda /> : <Navigate to="/" replace />} />
          <Route path="/metas" element={<Goals />} />
          <Route path="/mais" element={<More />} />
          <Route path="/analises" element={<Analytics />} />
          <Route path="/veiculo" element={driverMode ? <VehicleScreen /> : <Navigate to="/" replace />} />
          <Route path="/corrida" element={driverMode ? <RideAnalyzer /> : <Navigate to="/" replace />} />
          <Route path="/planejamento" element={<Planning />} />
          <Route path="/cartoes" element={<Cards />} />
          <Route path="/config" element={<SettingsScreen />} />
          <Route path="/dividas" element={<DebtsScreen />} />
          {/* Imóveis e investimentos ficam fora do motorista (regra 2). */}
          <Route path="/imoveis" element={driverMode ? <Navigate to="/" replace /> : <PropertiesScreen />} />
          <Route path="/investimentos" element={driverMode ? <Navigate to="/" replace /> : <InvestmentsScreen />} />
          <Route path="*" element={<Home />} />
        </Routes>
        </React.Suspense>
      </div>
      <Fab />
      <BottomNav />
    </>
  )
}

export default function App() {
  return (
    <StoreProvider>
      <ToastProvider>
        <HashRouter>
          <Shell />
        </HashRouter>
      </ToastProvider>
    </StoreProvider>
  )
}
