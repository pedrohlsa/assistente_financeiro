// Aba "Mais" — hub de navegação (seção 4). Cada atalho mostra um dado vivo do
// usuário no lugar de uma descrição fixa: o que vence, a fatura aberta, a
// próxima troca. Uma lista de nomes genéricos não dizia nada sobre ninguém.
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useStore } from '../store/store'
import { cashObligationsUntil, kmCost, monthStats } from '../services/calc'
import { cardsOverview } from '../services/cards'
import { isDriver } from '../services/profile'
import { RideOverlayStatus, rideOverlay, rideOverlayAvailable } from '../services/rideOverlay'
import { addDays, fmtBRL, fmtNum, fromISO, todayISO } from '../utils/format'
import { useToast } from '../components/ui'

const PERFIL: Record<string, string> = {
  driver: 'Motorista de aplicativo',
  autonomo: 'Autônomo',
  clt: 'Salário fixo',
  business: 'Negócio próprio',
  negocio: 'Negócio próprio',
  other: 'Controle pessoal',
}

const svg = (d: React.ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
)
const Ic = {
  calendar: svg(<><rect x="3.5" y="5" width="17" height="15" rx="3" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>),
  card: svg(<><rect x="3" y="5.5" width="18" height="13" rx="3" /><path d="M3 10h18M7 15h4" /></>),
  car: svg(<><path d="M5 16.5V12l1.6-4.2A2 2 0 0 1 8.5 6.5h7a2 2 0 0 1 1.9 1.3L19 12v4.5" /><path d="M4 12h16v4.5H4z" /><circle cx="7.5" cy="16.5" r="1.6" /><circle cx="16.5" cy="16.5" r="1.6" /></>),
  gear: svg(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>),
  save: svg(<><path d="M12 3v12M7 10l5 5 5-5" /><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></>),
  shield: svg(<><path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.3-7.5 9.5-4.3-1.2-7.5-4.9-7.5-9.5V6z" /><path d="M9 12l2 2 4-4" /></>),
  radar: svg(<><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4.5" /><path d="M12 12l5-5" /></>),
  chevron: svg(<path d="M9 6l6 6-6 6" />),
}

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

export default function More() {
  const { state } = useStore()
  const toast = useToast()
  const driver = isDriver(state.settings)
  const hoje = todayISO()
  const [overlayStatus, setOverlayStatus] = useState<RideOverlayStatus | null>(null)
  const overlayAvailable = rideOverlayAvailable() && driver
  const costs = useMemo(() => kmCost(state), [state])

  const mes = useMemo(() => monthStats(state), [state])
  const contas = useMemo(() => cashObligationsUntil(state, addDays(hoje, 7), hoje).filter(o => !o.unconfirmed), [state, hoje])
  const atrasadas = contas.filter(o => o.inDays < 0).length
  const cartoes = useMemo(() => cardsOverview(state), [state])
  const temCartao = (state.cards || []).length > 0 || (state.installmentPlans || []).length > 0
  const proximaTroca = useMemo(() => {
    const odo = state.vehicle?.odometer || 0
    return state.maintenance
      .filter(m => m.lifeKm > 0)
      .map(m => ({ nome: m.name, falta: m.kmInstalled + m.lifeKm - odo }))
      .sort((a, b) => a.falta - b.falta)[0]
  }, [state.maintenance, state.vehicle])

  const refreshOverlay = useCallback(async () => {
    if (!overlayAvailable) return
    try { setOverlayStatus(await rideOverlay.getStatus()) } catch { setOverlayStatus(null) }
  }, [overlayAvailable])

  useEffect(() => {
    refreshOverlay()
    window.addEventListener('focus', refreshOverlay)
    return () => window.removeEventListener('focus', refreshOverlay)
  }, [refreshOverlay])

  const startOverlay = async () => {
    if (!overlayStatus?.overlayPermission) {
      await rideOverlay.openOverlaySettings()
      toast({ text: 'Permita que o AssistFin apareça sobre outros apps e volte aqui.' })
      return
    }
    if (!overlayStatus.notificationAccess) {
      await rideOverlay.openNotificationSettings()
      toast({ text: 'Ative “Ofertas de corrida no AssistFin” e volte aqui.' })
      return
    }
    try {
      await rideOverlay.start({ costPerKm: costs.total, minPerKm: costs.minRecommended })
      await refreshOverlay()
      toast({ text: 'Analisador flutuante ativado.' })
    } catch {
      toast({ text: 'Não foi possível ativar. Confira as duas permissões.' })
    }
  }

  const stopOverlay = async () => {
    await rideOverlay.stop()
    await refreshOverlay()
    toast({ text: 'Analisador flutuante desativado.' })
  }

  const nome = state.settings.name?.trim()
  const sobra = mes.profit
  const planejamento = contas.length
    ? `${contas.length} ${contas.length === 1 ? 'conta vence' : 'contas vencem'} em 7 dias · ${fmtBRL(contas.reduce((a, o) => a + o.amount, 0))}`
    : 'Nada vence nos próximos 7 dias'
  const cartao = !temCartao ? 'Nenhum cartão cadastrado'
    : cartoes.openInvoicesTotal > 0 ? `Fatura aberta: ${fmtBRL(cartoes.openInvoicesTotal)}` : 'Nenhuma fatura em aberto'
  const veiculo = !state.vehicle ? 'Cadastre seu carro'
    : proximaTroca ? (proximaTroca.falta > 0 ? `${proximaTroca.nome}: troca em ${fmtNum(proximaTroca.falta, 0)} km` : `${proximaTroca.nome}: troca vencida`)
      : costs.total > 0 ? `Custo de ${fmtBRL(costs.total)}/km` : `${state.vehicle.brand} ${state.vehicle.model}`.trim()

  return (
    <div className="fade-slide more">
      <header className="more-profile">
        <div className="more-avatar" aria-hidden="true">{(nome || 'V').charAt(0).toUpperCase()}</div>
        <div className="grow">
          <h1>{nome || 'Você'}</h1>
          <p className="tiny">{PERFIL[state.settings.profile] || 'Controle pessoal'} · dados só neste aparelho{state.settings.demo ? ' · demonstração' : ''}</p>
        </div>
        <Link to="/config" className="btn btn-soft btn-sm">Editar</Link>
      </header>

      <Link to="/analises" className="card tappable more-month">
        <div className="spread">
          <h3>Seu {MESES[fromISO(hoje).getMonth()]} até agora</h3>
          <span className="more-go">Análises {Ic.chevron}</span>
        </div>
        <div className="more-month-grid">
          <div><span className="more-num">{fmtBRL(mes.income)}</span><span className="more-cap">Entrou</span></div>
          <div><span className="more-num">{fmtBRL(mes.expense)}</span><span className="more-cap">Saiu</span></div>
          <div>
            <span className={`more-num ${sobra < 0 ? 'neg' : 'pos'}`}>{fmtBRL(Math.abs(sobra))}</span>
            <span className="more-cap">{sobra < 0 ? 'Déficit do mês' : 'Sobra do mês'}</span>
          </div>
        </div>
      </Link>

      <div className="section-title"><h2>Organizar</h2></div>
      <div className="more-tiles">
        <Link to="/planejamento" className="card tappable more-tile">
          <span className="more-ic">{Ic.calendar}</span>
          <span className="more-tile-title">Planejamento</span>
          <span className={`more-tile-live ${atrasadas ? 'warn' : ''}`}>{atrasadas ? `${atrasadas} em atraso · ${planejamento}` : planejamento}</span>
        </Link>
        <Link to="/cartoes" className="card tappable more-tile">
          <span className="more-ic">{Ic.card}</span>
          <span className="more-tile-title">Cartões e parcelas</span>
          <span className="more-tile-live">{cartao}</span>
        </Link>
        {driver && (
          <Link to="/veiculo" className="card tappable more-tile more-tile-wide">
            <span className="more-ic">{Ic.car}</span>
            <span className="more-tile-title">Meu veículo</span>
            <span className={`more-tile-live ${proximaTroca && proximaTroca.falta <= 0 ? 'warn' : ''}`}>{veiculo}</span>
          </Link>
        )}
      </div>

      {overlayAvailable && (
        <div className={`card more-overlay ${overlayStatus?.running ? 'on' : ''}`}>
          <div className="row">
            <span className="more-ic">{Ic.radar}</span>
            <div className="grow">
              <h3>Analisador flutuante de corridas</h3>
              <p className="tiny">{overlayStatus?.running ? 'Ativo sobre Uber, 99 e inDrive' : 'Mostra o R$/km de cada oferta sobre os apps'}</p>
            </div>
            <span className={`badge ${overlayStatus?.running ? 'pos' : 'neutral'}`}>{overlayStatus?.running ? 'Ativo' : 'Inativo'}</span>
          </div>
          <p className="tiny" style={{ marginTop: 10 }}>
            Funciona só neste aparelho: lê o valor e a distância da notificação da oferta e desconta o custo do seu veículo.
            Não lê senhas nem a tela inteira.
          </p>
          <div className="suggestion-row" style={{ marginTop: 12 }}>
            {!overlayStatus?.overlayPermission && <button className="btn btn-soft btn-sm" onClick={() => rideOverlay.openOverlaySettings()}>1. Permitir sobreposição</button>}
            {!overlayStatus?.notificationAccess && <button className="btn btn-soft btn-sm" onClick={() => rideOverlay.openNotificationSettings()}>2. Permitir notificações</button>}
            {overlayStatus?.running
              ? <button className="btn btn-danger-soft btn-sm" onClick={stopOverlay}>Desativar painel</button>
              : <button className="btn btn-primary btn-sm" onClick={startOverlay}>Ativar painel</button>}
          </div>
        </div>
      )}

      <div className="section-title"><h2>App</h2></div>
      <div className="card more-list">
        <Link to="/config" className="more-row">
          <span className="more-ic">{Ic.gear}</span>
          <span className="grow"><span className="more-row-title">Configurações</span><span className="tiny">Perfil, metas, custos e notificações</span></span>
          <span className="more-chev">{Ic.chevron}</span>
        </Link>
        <Link to="/config" className="more-row">
          <span className="more-ic">{Ic.save}</span>
          <span className="grow"><span className="more-row-title">Backup e exportação</span><span className="tiny">Seus dados ficam só aqui: salve uma cópia de vez em quando</span></span>
          <span className="more-chev">{Ic.chevron}</span>
        </Link>
        <Link to="/config" className="more-row">
          <span className="more-ic">{Ic.shield}</span>
          <span className="grow"><span className="more-row-title">Privacidade e assistente</span><span className="tiny">O que sai do aparelho e o que o assistente aprende</span></span>
          <span className="more-chev">{Ic.chevron}</span>
        </Link>
      </div>
    </div>
  )
}
