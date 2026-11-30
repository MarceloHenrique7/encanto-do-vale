import {
  FormEvent,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'

import { formatCurrency, formatPhone } from '@/lib/formatters'
import { storeConfig } from '@/config/store'
import {
  calculateDeliveryEstimateMinutes,
  formatDeliveryEstimate,
  formatEstimatedArrival,
} from '@/lib/deliveryEstimate'
import CatalogManager from '@/components/CatalogManager'
import StoreSettingsManager from '@/components/StoreSettingsManager'
import LoyaltyManager from '@/components/LoyaltyManager'
import CustomerManager from '@/components/CustomerManager'
import {
  FiBell,
  FiAward,
  FiExternalLink,
  FiGrid,
  FiLogOut,
  FiRefreshCw,
  FiSearch,
  FiSettings,
  FiShoppingBag,
  FiTag,
  FiUsers,
  FiClock,
  FiTruck,
  FiCheckCircle,
} from 'react-icons/fi'

const CampaignManager = lazy(() => import('@/components/CampaignManager'))

type RestaurantStatus =
  | 'awaiting_payment'
  | 'new'
  | 'accepted'
  | 'preparing'
  | 'ready'
  | 'completed'
  | 'cancelled'

type ManagerOrder = {
  id: string
  status: string
  payment_status?: string | null
  payment_method?: 'online' | 'cash-delivery' | 'card-delivery'
  restaurant_status?: RestaurantStatus
  customer: {
    name: string
    phone: string
    email?: string
    address: string
    number: string
    neighborhood: string
    complement: string
  }
  items: Array<{
    id: string
    name: string
    image_src?: string
    option_label?: string
    extras?: Array<{
      id: string
      name: string
      price: number
    }>
    quantity: number
    unit_price: number
  }>
  delivery_method: 'pickup' | 'delivery'
  delivery_fee: number
  distanceKm?: number
  estimated_delivery_minutes?: number
  subtotal: number
  campaign_discount?: number
  total: number
  notes?: string
  created_at: string
  updated_at?: string
}

const managerSections = [
  { id: 'orders', label: 'Pedidos', icon: FiShoppingBag },
  { id: 'catalog', label: 'Cardápio', icon: FiGrid },
  { id: 'customers', label: 'Clientes', icon: FiUsers },
  { id: 'campaigns', label: 'Campanhas', icon: FiTag },
  { id: 'loyalty', label: 'Fidelidade', icon: FiAward },
  { id: 'settings', label: 'Configurações', icon: FiSettings },
] as const

function getRestaurantStatus(order: ManagerOrder): RestaurantStatus {
  return order.restaurant_status ??
    (order.status === 'paid' || order.payment_method === 'card-delivery' ||
      order.payment_method === 'cash-delivery' ? 'new' : 'awaiting_payment')
}

const statusLabels: Record<RestaurantStatus, string> = {
  awaiting_payment: 'Aguardando pagamento',
  new: 'Novo pedido',
  accepted: 'Em preparo',
  preparing: 'Em preparo',
  ready: 'Em entrega',
  completed: 'Finalizado',
  cancelled: 'Cancelado',
}

const nextActions: Partial<
  Record<RestaurantStatus, { status: RestaurantStatus; label: string }>
> = {
  new: { status: 'preparing', label: 'Iniciar preparo' },
  accepted: { status: 'ready', label: 'Saiu para entrega' },
  preparing: { status: 'ready', label: 'Saiu para entrega' },
  ready: { status: 'completed', label: 'Finalizar pedido' },
}

let alertAudioContext: AudioContext | null = null
let alertSource: AudioBufferSourceNode | null = null
let alertGain: GainNode | null = null

function getAudioContext() {
  const AudioContextClass =
    window.AudioContext ??
    (window as typeof window & { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext
  if (!AudioContextClass) return null
  alertAudioContext ??= new AudioContextClass()
  return alertAudioContext
}

function createAlertBuffer(context: AudioContext) {
  const duration = 2.45
  const buffer = context.createBuffer(
    1,
    Math.floor(context.sampleRate * duration),
    context.sampleRate,
  )
  const samples = buffer.getChannelData(0)
  const strikes = [0.08, 0.38, 0.68]
  const partials = [
    { frequency: 784, amplitude: 0.5, decay: 7.8 },
    { frequency: 1176, amplitude: 0.34, decay: 8.6 },
    { frequency: 1568, amplitude: 0.22, decay: 9.8 },
    { frequency: 2352, amplitude: 0.12, decay: 12 },
  ]

  for (let index = 0; index < samples.length; index += 1) {
    const time = index / context.sampleRate
    let sample = 0
    for (const strike of strikes) {
      const localTime = time - strike
      if (localTime < 0 || localTime > 0.9) continue
      const attack = Math.min(1, localTime / 0.003)
      for (const partial of partials) {
        const vibrato = 1 + 0.0025 * Math.sin(2 * Math.PI * 11 * localTime)
        const envelope =
          attack * Math.exp(-partial.decay * localTime) * partial.amplitude
        sample +=
          Math.sin(2 * Math.PI * partial.frequency * vibrato * localTime) *
          envelope
      }
      // Um clique curto ajuda o alerta a cortar o ruido da cozinha sem depender de arquivo externo.
      if (localTime < 0.012) {
        sample +=
          (Math.sin(2 * Math.PI * 3200 * localTime) * (0.012 - localTime)) /
          0.038
      }
    }
    samples[index] = Math.max(-0.86, Math.min(0.86, sample))
  }
  return buffer
}

async function unlockAudio() {
  const context = getAudioContext()
  if (!context) return false
  if (context.state === 'suspended') await context.resume()
  return context.state === 'running'
}

function startContinuousAlert(volume: number) {
  const context = getAudioContext()
  if (!context || context.state !== 'running') return false
  if (alertSource && alertGain) {
    alertGain.gain.setTargetAtTime(volume / 100, context.currentTime, 0.03)
    return true
  }

  const source = context.createBufferSource()
  const gain = context.createGain()
  source.buffer = createAlertBuffer(context)
  source.loop = true
  gain.gain.value = volume / 100
  source.connect(gain)
  gain.connect(context.destination)
  source.start()
  source.onended = () => {
    if (alertSource === source) {
      alertSource = null
      alertGain = null
    }
  }
  alertSource = source
  alertGain = gain
  return true
}

function stopContinuousAlert() {
  try {
    alertSource?.stop()
  } catch {
    // A fonte já pode ter sido encerrada pelo navegador.
  }
  alertSource = null
  alertGain = null
}

async function playAlertPreview(volume: number) {
  if (!(await unlockAudio())) return false
  const context = getAudioContext()
  if (!context) return false
  const source = context.createBufferSource()
  const gain = context.createGain()
  source.buffer = createAlertBuffer(context)
  source.loop = true
  gain.gain.value = volume / 100
  source.connect(gain)
  gain.connect(context.destination)
  source.start()
  source.stop(context.currentTime + 4.8)
  return true
}

function elapsedTime(date: string) {
  const minutes = Math.max(
    0,
    Math.floor((Date.now() - new Date(date).getTime()) / 60_000),
  )
  if (minutes < 1) return 'agora'
  if (minutes < 60) return `há ${minutes} min`
  return `há ${Math.floor(minutes / 60)}h`
}

function whatsappLink(phone: string) {
  const digits = phone.replace(/\D/g, '')
  return `https://wa.me/${digits.startsWith('55') ? digits : `55${digits}`}`
}

function paymentMethodLabel(method?: ManagerOrder['payment_method']) {
  if (method === 'cash-delivery') return 'Dinheiro na entrega'
  if (method === 'card-delivery') return 'Cartão na entrega'
  return 'Pagamento online'
}

export default function ManagerPage() {
  const [sessionState, setSessionState] = useState<
    'loading' | 'login' | 'authenticated'
  >('loading')
  const [configured, setConfigured] = useState(true)
  const [password, setPassword] = useState('')
  const [loginError, setLoginError] = useState('')
  const [orders, setOrders] = useState<ManagerOrder[]>([])
  const [filter, setFilter] = useState<'active' | RestaurantStatus>('active')
  const [orderSearch, setOrderSearch] = useState('')
  const [loadingOrders, setLoadingOrders] = useState(false)
  const [actionError, setActionError] = useState('')
  const [activeSection, setActiveSection] = useState<'orders' | 'catalog' | 'customers' | 'campaigns' | 'loyalty' | 'settings'>(
    'orders',
  )
  const [soundEnabled, setSoundEnabled] = useState(true)
  const [audioReady, setAudioReady] = useState(false)
  const [volume, setVolume] = useState(
    () => Math.max(75, Number(localStorage.getItem('manager-volume') ?? 90)),
  )
  const seenNewOrders = useRef<Set<string> | null>(null)
  const lastNotificationAt = useRef(0)
  const originalTitle = useRef(document.title)
  const ordersRequestInFlight = useRef(false)

  const loadOrders = useCallback(async (silent = false) => {
    if (ordersRequestInFlight.current) return
    ordersRequestInFlight.current = true
    if (!silent) setLoadingOrders(true)
    try {
      const response = await fetch('/api/admin/orders')
      if (response.status === 401) {
        setSessionState('login')
        return
      }
      const data = await response.json()
      const nextOrders: ManagerOrder[] = data.orders ?? []
      const currentNewIds = new Set(
        nextOrders
          .filter((order) => {
            const isDeliveryPaymentOrder =
              order.payment_method === 'cash-delivery' ||
              order.payment_method === 'card-delivery'
            const restaurantStatus =
              order.restaurant_status ??
              (order.status === 'paid' || isDeliveryPaymentOrder
                ? 'new'
                : 'awaiting_payment')
            return restaurantStatus === 'new'
          })
          .map((order) => order.id),
      )

      const newlyReceived =
        seenNewOrders.current &&
        [...currentNewIds].filter((id) => !seenNewOrders.current?.has(id))
      if (
        newlyReceived &&
        newlyReceived.length > 0 &&
        'Notification' in window &&
        Notification.permission === 'granted' &&
        Date.now() - lastNotificationAt.current > 10_000
      ) {
        lastNotificationAt.current = Date.now()
        new Notification('Novo pedido pago!', {
          body: 'Abra o gestor para aceitar e iniciar o preparo.',
          icon: 'https://i.ibb.co/RTXYmRKC/Chat-GPT-Image-27-de-mar-de-2026-22-55-42.png',
          requireInteraction: true,
          tag: newlyReceived[0],
        })
      }
      seenNewOrders.current = currentNewIds
      setOrders(nextOrders)
      setActionError('')
    } catch {
      setActionError('Não foi possível atualizar os pedidos.')
    } finally {
      ordersRequestInFlight.current = false
      setLoadingOrders(false)
    }
  }, [])

  useEffect(() => {
    async function loadSession() {
      const response = await fetch('/api/admin/session')
      const data = await response.json()
      setConfigured(data.configured)
      setSessionState(data.authenticated ? 'authenticated' : 'login')
    }
    loadSession()
  }, [])

  useEffect(() => {
    if (sessionState !== 'authenticated') return
    loadOrders()
    const eventSource = new EventSource('/api/admin/orders/stream')
    eventSource.onmessage = () => loadOrders(true)
    let fallbackInterval: number | undefined
    const stopFallback = () => {
      if (fallbackInterval) window.clearInterval(fallbackInterval)
      fallbackInterval = undefined
    }
    const startFallback = () => {
      fallbackInterval ??= window.setInterval(() => loadOrders(true), 30_000)
    }
    eventSource.onopen = stopFallback
    eventSource.onerror = startFallback
    const refreshOnReturn = () => {
      if (!document.hidden) loadOrders(true)
    }
    window.addEventListener('focus', refreshOnReturn)
    document.addEventListener('visibilitychange', refreshOnReturn)
    return () => {
      stopFallback()
      window.removeEventListener('focus', refreshOnReturn)
      document.removeEventListener('visibilitychange', refreshOnReturn)
      eventSource.close()
    }
  }, [loadOrders, sessionState])

  useEffect(() => {
    if (sessionState !== 'authenticated' || audioReady) return

    const enableAudio = () => {
      void activateAlerts(false)
    }

    void activateAlerts(false)
    window.addEventListener('pointerdown', enableAudio, { once: true })
    window.addEventListener('keydown', enableAudio, { once: true })
    window.addEventListener('focus', enableAudio)

    return () => {
      window.removeEventListener('pointerdown', enableAudio)
      window.removeEventListener('keydown', enableAudio)
      window.removeEventListener('focus', enableAudio)
    }
  }, [audioReady, sessionState])

  async function login(event: FormEvent) {
    event.preventDefault()
    setLoginError('')
    await activateAlerts(false)
    const response = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      setLoginError(data.error ?? 'Não foi possível entrar.')
      return
    }
    setPassword('')
    setSessionState('authenticated')
  }

  async function logout() {
    await fetch('/api/admin/logout', { method: 'POST' })
    setOrders([])
    setSessionState('login')
  }

  async function updateStatus(orderId: string, status: RestaurantStatus) {
    const response = await fetch(`/api/admin/orders/${orderId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      setActionError(data.error ?? 'Não foi possível atualizar o pedido.')
      return
    }
    setOrders((current) =>
      current.map((order) =>
        order.id === orderId
          ? { ...order, restaurant_status: status }
          : order,
      ),
    )
  }

  async function activateAlerts(playPreview = true) {
    const ready = await unlockAudio()
    setAudioReady(ready)
    setSoundEnabled(true)
    localStorage.setItem('manager-sound', 'on')
    if ('Notification' in window && Notification.permission === 'default') {
      await Notification.requestPermission()
    }
    if (ready && newCount > 0) {
      startContinuousAlert(volume)
    } else if (ready && playPreview) {
      await playAlertPreview(volume)
    }
  }

  const activeStatuses: RestaurantStatus[] = [
    'new',
    'accepted',
    'preparing',
    'ready',
  ]
  const filteredOrders = orders.filter((order) => {
    const status = getRestaurantStatus(order)
    const matchesFilter = filter === 'active'
      ? activeStatuses.includes(status)
      : status === filter || (filter === 'preparing' && status === 'accepted')
    const query = orderSearch.trim().toLowerCase().replace(/^#/, '')
    return matchesFilter && (!query ||
      order.customer.name.toLowerCase().includes(query) || order.id.toLowerCase().startsWith(query))
  })
  const counts = orders.reduce<Partial<Record<RestaurantStatus, number>>>((result, order) => {
    const status = getRestaurantStatus(order)
    const stage = status === 'accepted' ? 'preparing' : status
    result[stage] = (result[stage] ?? 0) + 1
    return result
  }, {})
  const newCount = counts.new ?? 0
  const orderMetrics = [
    { filter: 'new', label: 'Novos pedidos', icon: FiShoppingBag },
    { filter: 'preparing', label: 'Em preparo', icon: FiClock },
    { filter: 'ready', label: 'Em entrega', icon: FiTruck },
    { filter: 'completed', label: 'Finalizados', icon: FiCheckCircle },
  ] as const

  useEffect(() => {
    if (
      sessionState === 'authenticated' &&
      soundEnabled &&
      audioReady &&
      newCount > 0
    ) {
      startContinuousAlert(volume)
    } else {
      stopContinuousAlert()
    }
    return () => stopContinuousAlert()
  }, [audioReady, newCount, sessionState, soundEnabled, volume])

  useEffect(() => {
    if (sessionState !== 'authenticated' || newCount <= 0) {
      document.title = originalTitle.current
      return
    }

    let visible = false
    const interval = window.setInterval(() => {
      visible = !visible
      document.title = visible
        ? `(${newCount}) Novo pedido!`
        : originalTitle.current
    }, 900)

    return () => {
      window.clearInterval(interval)
      document.title = originalTitle.current
    }
  }, [newCount, sessionState])

  if (sessionState === 'loading') {
    return <main className="manager-loginPage">Carregando gestor…</main>
  }

  if (sessionState === 'login') {
    return (
      <main className="manager-loginPage">
        <section className="manager-loginCard">
          <div className="manager-brandMark"><img src={storeConfig.logoUrl} alt="" /></div>
          <span>Encanto do Vale</span>
          <h1>Gestor de pedidos</h1>
          <p>Entre para acompanhar a cozinha e as entregas em tempo real.</p>
          {!configured ? (
            <div className="manager-configWarning">
              Configure <code>ADMIN_PASSWORD</code> e{' '}
              <code>SESSION_SECRET</code> no `.env.local`.
            </div>
          ) : null}
          <form onSubmit={login}>
            <label>
              Senha do gestor
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                autoFocus
              />
            </label>
            <button type="submit" disabled={!configured || !password}>
              Entrar
            </button>
          </form>
          {loginError ? <p className="manager-error">{loginError}</p> : null}
          <a href="/">Voltar ao cardápio</a>
        </section>
      </main>
    )
  }

  return (
    <div className="manager-shell premium-manager">
      <header className="manager-header">
        <div className="manager-logo">
          <div className="manager-brandMark"><img src={storeConfig.logoUrl} alt="" /></div>
          <div>
            <strong>Encanto do Vale</strong>
            <span>Gestor da loja</span>
          </div>
        </div>
        <div className="manager-headerActions">
          <button
            type="button"
            className={soundEnabled && audioReady ? 'is-active' : ''}
            onClick={() => activateAlerts(true)}
          >
            <FiBell />
            {soundEnabled && audioReady ? 'Alertas ativos' : 'Ativar alertas'}
          </button>
          {activeSection === 'orders' ? <button type="button" disabled={loadingOrders} onClick={() => loadOrders()}>
            <FiRefreshCw />
            {loadingOrders ? 'Atualizando…' : 'Atualizar'}
          </button> : null}
          <button type="button" onClick={logout}><FiLogOut /> Sair</button>
        </div>
      </header>

      <main className="manager-main">
        <nav className="manager-sectionNav" aria-label="Áreas do gestor">
          <span className="manager-navLabel">Gestão da loja</span>
          {managerSections.map(({ id, label, icon: Icon }) => (
            <button type="button" key={id} className={activeSection === id ? 'is-active' : ''} aria-pressed={activeSection === id} onClick={() => setActiveSection(id)}>
              <Icon aria-hidden="true" />
              <span><strong>{label}</strong></span>
              {id === 'orders' && newCount > 0 ? <b>{newCount}</b> : null}
            </button>
          ))}
          <div className="manager-navDivider" />
          <a href="/" target="_blank" rel="noreferrer">
            <FiExternalLink />
            <span>
              <strong>Ver loja</strong>
            </span>
          </a>
        </nav>

        <section className="manager-content">
        {activeSection === 'catalog' ? <CatalogManager /> : activeSection === 'customers' ? <CustomerManager /> : activeSection === 'campaigns' ? (
          <Suspense fallback={<section className="store-settingsLoading">Carregando campanhas…</section>}>
            <CampaignManager />
          </Suspense>
        ) : activeSection === 'loyalty' ? <LoyaltyManager /> : activeSection === 'settings' ? <StoreSettingsManager /> : (
          <>
        <section className="manager-welcome">
          <div>
            <h1>Pedidos da loja</h1>
            <p>Acompanhe da confirmação à entrega.</p>
          </div>
        </section>
        <div className="premium-manager-metrics" aria-label="Resumo dos pedidos">
          {orderMetrics.map(({ filter: stage, label, icon: Icon }) => (
            <button key={stage} type="button" data-stage={stage} aria-pressed={filter === stage} onClick={() => setFilter(filter === stage ? 'active' : stage)}>
              <Icon aria-hidden="true" />
              <strong>{counts[stage] ?? 0}</strong>
              <span>{label}</span>
            </button>
          ))}
        </div>

        <section
          className={`manager-soundPanel${
            newCount > 0 && soundEnabled && audioReady ? ' is-alarming' : ''
          }`}
        >
          <div>
            <strong>
              {newCount > 0 && soundEnabled && audioReady
                ? 'Sininho tocando — aceite o pedido'
                : 'Alerta contínuo de novos pedidos'}
            </strong>
            <span>
              Mantenha o gestor aberto para receber avisos sonoros.
            </span>
          </div>
          <input
            type="range"
            min="50"
            max="100"
            value={volume}
            aria-label="Volume do alerta"
            onChange={(event) => {
              const nextVolume = Number(event.target.value)
              setVolume(nextVolume)
              localStorage.setItem('manager-volume', String(nextVolume))
            }}
          />
          <button
            type="button"
            onClick={() =>
              audioReady ? playAlertPreview(volume) : activateAlerts()
            }
          >
            {audioReady ? 'Testar sininho' : 'Ativar agora'}
          </button>
        </section>

        <div className="premium-order-toolbar">
        <nav className="manager-filters" aria-label="Filtrar pedidos">
          {[
            ['active', 'Em andamento'],
            ['new', 'Novos'],
            ['preparing', 'Em preparo'],
            ['ready', 'Em entrega'],
            ['awaiting_payment', 'Aguardando pagamento'],
            ['completed', 'Finalizados'],
            ['cancelled', 'Cancelados'],
          ].map(([value, label]) => (
            <button
              type="button"
              key={value}
              className={filter === value ? 'is-active' : ''}
              aria-pressed={filter === value}
              onClick={() => setFilter(value as typeof filter)}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="premium-search">
          <FiSearch aria-hidden="true" />
          <input type="search" aria-label="Buscar pedido por cliente ou código" placeholder="Cliente ou código" value={orderSearch} onChange={(event) => setOrderSearch(event.target.value)} />
        </div>
        </div>

        {actionError ? <p className="manager-error">{actionError}</p> : null}

        <section className="manager-orderGrid">
          {filteredOrders.length ? (
            filteredOrders.map((order) => {
              const restaurantStatus = getRestaurantStatus(order)
              const action = nextActions[restaurantStatus]
              const estimateMinutes =
                order.estimated_delivery_minutes ??
                calculateDeliveryEstimateMinutes(order.distanceKm)
              const estimatedArrival = formatEstimatedArrival(
                order.created_at,
                estimateMinutes,
              )
              return (
                <article
                  className={`manager-orderCard manager-orderCard--${restaurantStatus}`}
                  key={order.id}
                >
                  <div className="manager-orderTop">
                    <div>
                      <span>#{order.id.slice(0, 8).toUpperCase()}</span>
                      <strong>{order.customer.name}</strong>
                    </div>
                    <div>
                      <span>{elapsedTime(order.created_at)}</span>
                      <b>{statusLabels[restaurantStatus]}</b>
                    </div>
                  </div>
                  <div className="manager-orderItems">
                    {order.items.map((item, index) => (
                      <div className="manager-orderItem" key={`${item.id}-${index}`}>
                        <div className="manager-orderItemImage">
                          {item.image_src ? (
                            <img src={item.image_src} alt={item.name} loading="lazy" />
                          ) : (
                            <span aria-hidden="true">E</span>
                          )}
                        </div>
                        <strong>{item.quantity}×</strong>
                        <div className="manager-orderItemInfo">
                          <span>{item.name}</span>
                          {item.extras?.length ? (
                            <ul aria-label="Adicionais">
                              {item.extras.map((extra) => (
                                <li key={extra.id}>
                                  + {extra.name} ({formatCurrency(extra.price)} cada)
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                        <div className="manager-orderItemPrice">
                          <strong>{formatCurrency(item.unit_price * item.quantity)}</strong>
                          {item.quantity > 1 ? (
                            <small>{formatCurrency(item.unit_price)} cada</small>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                  {order.notes ? (
                    <p className="manager-orderNotes">Obs.: {order.notes}</p>
                  ) : null}
                  <div className="manager-orderDetails">
                    <div className="manager-orderDetail manager-orderDetail--wide">
                      <span>Cliente</span>
                      <strong>{order.customer.name}</strong>
                      <a
                        href={whatsappLink(order.customer.phone)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {formatPhone(order.customer.phone)} · Abrir WhatsApp
                      </a>
                    </div>
                    <div className="manager-orderDetail">
                      <span>Pagamento</span>
                      <strong>{paymentMethodLabel(order.payment_method)}</strong>
                      <small>
                        {order.payment_method === 'online'
                          ? order.status === 'paid'
                            ? 'Pagamento aprovado'
                            : 'Aguardando confirmação'
                          : 'Receber na entrega'}
                      </small>
                    </div>
                    <div className="manager-orderDetail">
                      <span>Distância e previsão</span>
                      <strong>
                        {Number(order.distanceKm ?? 0).toLocaleString('pt-BR')} km ·{' '}
                        {formatDeliveryEstimate(estimateMinutes)}
                      </strong>
                      {estimatedArrival ? (
                        <small>Chegada estimada até {estimatedArrival}</small>
                      ) : null}
                    </div>
                    <div className="manager-orderDetail manager-orderDetail--wide">
                      <span>Endereço completo</span>
                      <strong>
                        {order.customer.address}, {order.customer.number}
                      </strong>
                      <small>
                        {order.customer.neighborhood}
                        {order.customer.complement
                          ? ` · ${order.customer.complement}`
                          : ' · Sem complemento'}
                      </small>
                    </div>
                    <div className="manager-orderDetail">
                      <span>Valores</span>
                      <strong>Total {formatCurrency(order.total)}</strong>
                      <small>
                        Itens {formatCurrency(order.subtotal)} · Entrega{' '}
                        {formatCurrency(order.delivery_fee)}
                        {order.campaign_discount
                          ? ` · Desconto -${formatCurrency(order.campaign_discount)}`
                          : ''}
                      </small>
                    </div>
                    <div className="manager-orderDetail">
                      <span>Feito em</span>
                      <strong>
                        {new Date(order.created_at).toLocaleDateString('pt-BR')}
                      </strong>
                      <small>
                        {new Date(order.created_at).toLocaleTimeString('pt-BR', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </small>
                    </div>
                  </div>
                  <div className="manager-orderFooter">
                    <strong>{formatCurrency(order.total)}</strong>
                    <div>
                      {action ? (
                        <button
                          type="button"
                          className="manager-primaryAction"
                          onClick={() => updateStatus(order.id, action.status)}
                        >
                          {action.label}
                        </button>
                      ) : null}
                      {!['completed', 'cancelled'].includes(restaurantStatus) ? (
                        <button
                          type="button"
                          className="manager-cancelAction"
                          onClick={() => updateStatus(order.id, 'cancelled')}
                        >
                          Cancelar
                        </button>
                      ) : null}
                    </div>
                  </div>
                </article>
              )
            })
          ) : (
            <div className="manager-empty">
              <span>✓</span>
              <strong>{loadingOrders ? 'Carregando pedidos…' : orderSearch.trim() ? 'Nenhum pedido encontrado' : 'Nenhum pedido nesta etapa'}</strong>
              {orderSearch.trim() ? <button type="button" onClick={() => setOrderSearch('')}>Limpar busca</button> : null}
            </div>
          )}
        </section>
          </>
        )}
        </section>
      </main>
    </div>
  )
}
