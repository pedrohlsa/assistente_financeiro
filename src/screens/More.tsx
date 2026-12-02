import { Building2, CalendarDays, CarFront, ChevronRight, CreditCard, Download, HandCoins, Radar, Settings, ShieldCheck, Target, TrendingUp } from 'lucide-react'
import { Avatar } from '../components/design'
// Aba "Mais" — hub de navegação (seção 4). Cada atalho mostra um dado vivo do
// usuário no lugar de uma descrição fixa: o que vence, a fatura aberta, a
// próxima troca. Uma lista de nomes genéricos não dizia nada sobre ninguém.
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useStore } from '../store/store'
import { cashObligationsUntil, kmCost, monthStats } from '../services/calc'
import { cardsOverview } from '../services/cards'
import { isBusiness, isDriver } from '../services/profile'
import { backupStatus, backupStatusText } from '../services/backupReminder'
import { cardDebts, debtSummary, receivableSummary } from '../services/debts'
import { activeInvestments } from '../services/investments'
import { RideOverlayStatus, rideOverlay, rideOverlayAvailable } from '../services/rideOverlay'
import { sentenceCase } from '../utils/text'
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

const Ic={calendar:<CalendarDays/>,card:<CreditCard/>,car:<CarFront/>,gear:<Settings/>,save:<Download/>,shield:<ShieldCheck/>,radar:<Radar/>,chevron:<ChevronRight/>}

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
  const deb = debtSummary(state)
  const rec = receivableSummary(state)
  // O cartão com fatura é dívida também: a tela de dívidas já lista, e o
  // atalho dizia "Nada anotado" com fatura em aberto.
  const doCartao = cardDebts(state).reduce((a, c) => a + c.owed, 0)
  const devo = deb.total + doCartao
  const dividas = deb.count === 0 && rec.count === 0 && doCartao <= 0 ? 'Nada anotado'
    : [devo > 0 ? `Devo ${fmtBRL(devo)}` : '', rec.count ? `me devem ${fmtBRL(rec.total)}` : ''].filter(Boolean).join(' · ').replace(/^m/, 'M')
  const cartao = !temCartao ? 'Nenhum cartão cadastrado'
    : cartoes.openInvoicesTotal > 0 ? `Fatura aberta: ${fmtBRL(cartoes.openInvoicesTotal)}` : 'Nenhuma fatura em aberto'
  const veiculo = !state.vehicle ? 'Cadastre seu carro'
    : proximaTroca ? (proximaTroca.falta > 0 ? `${proximaTroca.nome}: troca em ${fmtNum(proximaTroca.falta, 0)} km` : `${proximaTroca.nome}: troca vencida`)
      : costs.total > 0 ? `Custo de ${fmtBRL(costs.total)}/km` : `${state.vehicle.brand} ${state.vehicle.model}`.trim()

  const imoveis = state.properties || []
  const investimentos = activeInvestments(state.investments)
  // Sem aviso no celular pela web (iPhone), o destaque daqui é o lembrete.
  const investimentoVencido = investimentos.find(i => i.maturityDate && i.maturityDate <= addDays(hoje, 3))

  return (
    <div className="fade-slide more">
      <header className="more-profile">
        <Avatar name={nome || 'Você'}/>
        <div className="grow">
          <h1>{nome || 'Você'}</h1>
          <p className="tiny">{PERFIL[state.settings.profile] || 'Controle pessoal'} · dados só neste aparelho{state.settings.demo ? ' · demonstração' : ''}</p>
        </div>
        <Link to="/config" className="btn btn-soft btn-sm">Editar</Link>
      </header>

      <Link to="/analises" className="card tappable more-month">
        <div className="spread">
          <h3>Seu {MESES[fromISO(hoje).getMonth()]} até agora</h3>
          <span className="more-go">{driver ? 'Análises' : 'Detalhes'} {Ic.chevron}</span>
        </div>
        <div className="more-month-grid">
          <div><span className="more-num">{fmtBRL(mes.income)}</span><span className="more-cap">Entrou</span></div>
          <div><span className="more-num">{fmtBRL(mes.expense)}</span><span className="more-cap">Saiu</span></div>
          <div>
            <span className={`more-num ${sobra < 0 ? 'neg' : 'pos'}`}>{fmtBRL(Math.abs(sobra))}</span>
            <span className="more-cap">{driver ? (sobra < 0 ? 'Déficit do mês' : 'Sobra do mês') : sobra < 0 ? 'Faltou' : 'Sobrou'}</span>
          </div>
        </div>
      </Link>

      <div className="section-title"><h2>Organizar</h2></div>
      <div className="more-tiles">
        <Link to="/planejamento" className="card tappable more-tile">
          <span className="more-ic">{Ic.calendar}</span>
          <span className="more-tile-title">{driver ? 'Planejamento' : 'Contas e entradas de todo mês'}</span>
          <span className={`more-tile-live ${atrasadas ? 'warn' : ''}`}>{atrasadas ? `${atrasadas} em atraso · ${planejamento}` : planejamento}</span>
        </Link>
        <Link to="/cartoes" className="card tappable more-tile">
          <span className="more-ic">{Ic.card}</span>
          <span className="more-tile-title">{driver ? 'Cartões e parcelas' : 'Cartões e compras parceladas'}</span>
          <span className="more-tile-live">{cartao}</span>
        </Link>
        <Link to="/dividas" className="card tappable more-tile">
          <span className="more-ic"><HandCoins /></span>
          <span className="more-tile-title">{driver ? 'Dívidas e empréstimos' : 'Quem eu devo e quem me deve'}</span>
          <span className="more-tile-live">{dividas}</span>
        </Link>
        {!driver && !isBusiness(state.settings) && (
          <Link to="/imoveis" className="card tappable more-tile">
            <span className="more-ic"><Building2 /></span>
            <span className="more-tile-title">Imóveis</span>
            <span className="more-tile-live">{imoveis.length === 0 ? 'Cadastre seus imóveis' : imoveis.length === 1 ? '1 imóvel' : `${imoveis.length} imóveis`}</span>
          </Link>
        )}
        {!driver && (
          <Link to="/investimentos" className="card tappable more-tile">
            <span className="more-ic"><TrendingUp /></span>
            <span className="more-tile-title">Investimentos</span>
            <span className={`more-tile-live ${investimentoVencido ? 'warn' : ''}`}>{investimentos.length === 0 ? 'Nenhum cadastrado' : investimentoVencido ? `${sentenceCase(investimentoVencido.name)} ${investimentoVencido.maturityDate! <= hoje ? 'venceu' : 'vence em breve'}` : `${fmtBRL(investimentos.reduce((n, i) => n + i.amount, 0))} aplicados`}</span>
          </Link>
        )}
        {isBusiness(state.settings) && <Link to="/metas" className="card tappable more-tile"><span className="more-ic"><Target/></span><span className="more-tile-title">Metas</span><span className="more-tile-live">{state.goals.length === 0 ? 'Nenhuma meta ainda' : state.goals.length === 1 ? '1 meta' : `${state.goals.length} metas`}</span></Link>}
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
          <span className="grow"><span className="more-row-title">Configurações</span><span className="tiny">{driver ? 'Perfil, metas, custos e notificações' : 'Seu nome, seu perfil e os avisos'}</span></span>
          <span className="more-chev">{Ic.chevron}</span>
        </Link>
        <Link to="/config?secao=backup" className="more-row">
          <span className="more-ic">{Ic.save}</span>
          <span className="grow"><span className="more-row-title">{driver ? 'Backup e exportação' : 'Cópia de segurança'}</span><span className="tiny">{backupStatusText(backupStatus(state))}</span></span>
          <span className="more-chev">{Ic.chevron}</span>
        </Link>
        <Link to="/config?secao=privacidade" className="more-row">
          <span className="more-ic">{Ic.shield}</span>
          <span className="grow"><span className="more-row-title">Privacidade e assistente</span><span className="tiny">O que sai do aparelho e o que o assistente aprende</span></span>
          <span className="more-chev">{Ic.chevron}</span>
        </Link>
      </div>
    </div>
  )
}
