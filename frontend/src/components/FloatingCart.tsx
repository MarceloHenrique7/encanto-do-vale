import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  FiArrowRight,
  FiArrowLeft,
  FiCheck,
  FiCreditCard,
  FiLock,
  FiMapPin,
  FiPlus,
  FiShoppingBag,
  FiTag,
  FiX,
} from 'react-icons/fi'

import {
  formatPhone,
  loadGuestCustomer,
  saveGuestCustomer,
  type CustomerUser,
} from '@/components/CustomerAuthGate'
import { fromCents, toCents, type ResolvedCartItem } from '@/domain/cart'
import { formatCurrency } from '@/lib/formatters'
import { trackMetaEvent, trackMetaPurchaseOnce } from '@/lib/metaPixel'
import { getStoreHoursStatus } from '@/lib/storeHours'
import { useStoreSettings } from '@/features/settings/storeSettingsStore'

const PaymentBrick = lazy(() => import('@/components/PaymentBrick'))

type FloatingCartProps = {
  resolvedItems: ResolvedCartItem[]
  isOpen: boolean
  onOpen: () => void
  onClose: () => void
  onUpdateQuantity: (
    productId: string,
    optionId: string | undefined,
    nextQuantity: number,
    extras?: string[],
  ) => void
  whatsappPhone: string
  showTrigger?: boolean
  customerAccount: CustomerUser | null
  onCustomerAccount: (user: CustomerUser) => void
  onLoginRequest: () => void
}

type PaymentMethod = 'online' | 'card-delivery' | 'cash-delivery'

type PaymentResult = {
  payment_id?: string | number
  status?: string
  status_detail?: string
  order_id: string
  point_of_interaction?: {
    transaction_data?: {
      qr_code?: string
      qr_code_base64?: string
      ticket_url?: string
    }
  } | null
}

type CheckoutSession = {
  orderId: string
  total: number
  fingerprint: string
}

type CampaignCoupon = {
  campaignId: string
  campaignName: string
  code: string
  discount: number
  discountType: 'fixed' | 'percentage' | 'free_delivery'
}

type DeliveryZone = {
  neighborhood: string
  distanceKm: number
  deliveryFee: number
  formattedDeliveryFee: string
}

type DeliveryQuote = {
  available: boolean
  neighborhood?: string
  distanceKm?: number
  deliveryFee?: number
  formattedDeliveryFee?: string
  quoteToken?: string
  tierMaxKm?: number
  matchedAddress?: string
  message?: string
}

type SavedAddress = {
  id: string
  label: string
  recipientName: string
  phone: string
  address: string
  number: string
  neighborhood: string
  complement: string
  isDefault: boolean
}

const paymentLabels: Record<PaymentMethod, string> = {
  online: 'Pix ou cartão online',
  'card-delivery': 'Cartão na entrega',
  'cash-delivery': 'Dinheiro na entrega',
}

function buildWhatsappLink(phone: string, message: string) {
  const normalizedPhone = phone.replace(/\D/g, '')
  return normalizedPhone
    ? `https://wa.me/${normalizedPhone}?text=${encodeURIComponent(message)}`
    : '#'
}

function getTrackingUrl(orderId: string) {
  return `${window.location.origin}/pedido/${orderId}`
}

export default function FloatingCart({
  resolvedItems,
  isOpen,
  onOpen,
  onClose,
  onUpdateQuantity,
  whatsappPhone,
  customerAccount,
  onCustomerAccount,
  onLoginRequest,
  showTrigger = true,
}: FloatingCartProps) {
  const guestCustomer = loadGuestCustomer()
  const [step, setStep] = useState<'bag' | 'checkout'>('bag')
  const scrollAreaRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const [deliveryMethod] = useState<'delivery'>('delivery')
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('online')
  const [customer, setCustomer] = useState({
    name: customerAccount?.name ?? guestCustomer.name,
    phone: customerAccount?.phone ?? guestCustomer.phone,
    email: '',
    address: '',
    number: '',
    neighborhood: '',
    complement: '',
  })
  const [notes, setNotes] = useState('')
  const [rewardCode, setRewardCode] = useState('')
  const [campaignCode, setCampaignCode] = useState('')
  const [appliedCoupon, setAppliedCoupon] = useState<CampaignCoupon | null>(null)
  const [couponState, setCouponState] = useState<
    'idle' | 'validating' | 'applied' | 'error'
  >('idle')
  const [couponMessage, setCouponMessage] = useState('')
  const [session, setSession] = useState<CheckoutSession | null>(null)
  const [paymentResult, setPaymentResult] = useState<PaymentResult | null>(null)
  const [checkoutState, setCheckoutState] = useState<
    'idle' | 'creating' | 'paying' | 'success' | 'error'
  >('idle')
  const [message, setMessage] = useState('')
  const [copied, setCopied] = useState(false)
  const [deliveryZones, setDeliveryZones] = useState<DeliveryZone[]>([])
  const [deliveryMode, setDeliveryMode] = useState<'fixed-zones' | 'route' | null>(null)
  const [deliveryConfigRevision, setDeliveryConfigRevision] = useState(0)
  const [quoteRequest, setQuoteRequest] = useState<{ key: string } | null>(null)
  const [quoteResult, setQuoteResult] = useState<{ key: string; quote: DeliveryQuote } | null>(null)
  const [deliveryState, setDeliveryState] = useState<
    'loading-zones' | 'idle' | 'calculating' | 'ready' | 'error'
  >('loading-zones')
  const [unsupportedNeighborhood, setUnsupportedNeighborhood] = useState(false)
  const [deliveryError, setDeliveryError] = useState('')
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([])
  const [selectedAddressId, setSelectedAddressId] = useState('')
  const [addressLabel, setAddressLabel] = useState('Casa')
  const [addressesState, setAddressesState] = useState<
    'idle' | 'loading' | 'error'
  >('idle')
  const appliedSavedAddressFor = useRef('')
  const checkoutSubmissionInFlight = useRef(false)
  const [paymentSubmitting, setPaymentSubmitting] = useState(false)
  const drawerBusy = checkoutState === 'creating' || paymentSubmitting
  const drawerBusyRef = useRef(false)
  drawerBusyRef.current = drawerBusy
  const settings = useStoreSettings()
  const storeHours = getStoreHoursStatus(new Date(), settings.weeklyHours)
  const availablePaymentMethods = useMemo(
    () => ([
      settings.features.onlinePaymentEnabled ? 'online' : null,
      settings.features.cardOnDeliveryEnabled ? 'card-delivery' : null,
      settings.features.cashOnDeliveryEnabled ? 'cash-delivery' : null,
    ].filter(Boolean) as PaymentMethod[]),
    [settings.features],
  )

  useEffect(() => {
    if (!session &&
      availablePaymentMethods.length &&
      !availablePaymentMethods.includes(paymentMethod)
    ) {
      setPaymentMethod(availablePaymentMethods[0])
    }
  }, [availablePaymentMethods, paymentMethod, session])

  useEffect(() => {
    if (!isOpen) return

    const bodyOverflow = document.body.style.overflow
    const documentOverflow = document.documentElement.style.overflow
    const documentOverscroll = document.documentElement.style.overscrollBehavior
    const previousFocus = document.activeElement

    document.body.style.overflow = 'hidden'
    document.documentElement.style.overflow = 'hidden'
    document.documentElement.style.overscrollBehavior = 'none'
    closeButtonRef.current?.focus()

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !drawerBusyRef.current) onClose()
    }
    window.addEventListener('keydown', closeOnEscape)

    return () => {
      document.body.style.overflow = bodyOverflow
      document.documentElement.style.overflow = documentOverflow
      document.documentElement.style.overscrollBehavior = documentOverscroll
      window.removeEventListener('keydown', closeOnEscape)
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus()
      else window.requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.cart-bottomBar')?.focus())
    }
  }, [isOpen, onClose])

  useEffect(() => {
    if (!customerAccount || session) return
    setCustomer((current) => ({
      ...current,
      name: customerAccount.name,
      phone: customerAccount.phone,
    }))
  }, [customerAccount, session])

  useEffect(() => {
    if (!isOpen || !settings.features.onlinePaymentEnabled) return
    void import('@/components/PaymentBrick')
  }, [isOpen, settings.features.onlinePaymentEnabled])

  useEffect(() => {
    if (!customerAccount) {
      setSavedAddresses([])
      setSelectedAddressId('')
      appliedSavedAddressFor.current = ''
      return
    }

    const controller = new AbortController()
    setAddressesState('loading')
    fetch('/api/addresses', { signal: controller.signal })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}))
        if (!response.ok) {
          throw new Error(data.error ?? 'Não foi possível carregar seus endereços.')
        }
        const addresses = Array.isArray(data.addresses) ? data.addresses : []
        setSavedAddresses(addresses)
        setAddressesState('idle')
        const preferred =
          addresses.find((address: SavedAddress) => address.isDefault) ??
          addresses[0]
        if (
          preferred &&
          !session &&
          appliedSavedAddressFor.current !== customerAccount.id
        ) {
          appliedSavedAddressFor.current = customerAccount.id
          selectSavedAddress(preferred)
        }
      })
      .catch((error) => {
        if (controller.signal.aborted) return
        console.error('Falha ao carregar endereços:', error)
        setAddressesState('error')
      })

    return () => controller.abort()
  }, [customerAccount, session])

  useEffect(() => {
    const controller = new AbortController()

    async function loadDeliveryZones() {
      try {
        const response = await fetch('/api/delivery-zones', {
          signal: controller.signal,
        })
        const data = await response.json().catch(() => ({}))
        if (!response.ok || !Array.isArray(data.zones)) {
          throw new Error('Não foi possível carregar os bairros atendidos.')
        }
        setDeliveryZones(data.zones)
        setDeliveryMode(data.calculationMode === 'route' ? 'route' : 'fixed-zones')
        setDeliveryState('idle')
      } catch (error) {
        if (controller.signal.aborted) return
        setDeliveryState('error')
        setDeliveryError(
          error instanceof Error
            ? error.message
            : 'Não foi possível carregar os bairros atendidos.',
        )
      }
    }

    loadDeliveryZones()
    return () => controller.abort()
  }, [deliveryConfigRevision])

  const routeMode = deliveryMode === 'route'
  const quoteStreet = routeMode ? customer.address : ''
  const quoteNumber = routeMode ? customer.number : ''
  const neighborhood = customer.neighborhood
  const routeAddressComplete = Boolean(quoteStreet.trim() && quoteNumber.trim() && neighborhood.trim())
  const deliveryKey = JSON.stringify([quoteStreet, quoteNumber, neighborhood])
  const deliveryQuote = quoteResult?.key === deliveryKey ? quoteResult.quote : null

  useEffect(() => {
    if (!deliveryMode || !neighborhood.trim() ||
      (routeMode && (!routeAddressComplete || quoteRequest?.key !== deliveryKey))) return

    const controller = new AbortController()
    setDeliveryState('calculating')
    setDeliveryError('')

    async function calculateDelivery() {
      try {
        const response = await fetch('/api/calculate-delivery', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            neighborhood,
            ...(routeMode ? { address: quoteStreet, number: quoteNumber } : {}),
            deliveryType: 'delivery',
          }),
          signal: controller.signal,
        })
        const data: DeliveryQuote = await response.json().catch(() => ({
          available: false,
        }))
        if (controller.signal.aborted) return
        if (!response.ok || !data.available || (routeMode && !data.quoteToken)) {
          throw new Error(data.message ?? 'Não foi possível calcular a entrega.')
        }
        setQuoteResult({ key: deliveryKey, quote: data })
        setDeliveryState('ready')
      } catch (error) {
        if (controller.signal.aborted) return
        setQuoteResult(null)
        setDeliveryState('error')
        setDeliveryError(
          error instanceof Error
            ? error.message
            : 'Não foi possível calcular a entrega.',
        )
      }
    }

    calculateDelivery()
    return () => controller.abort()
  }, [deliveryKey, deliveryMode, neighborhood, quoteNumber, quoteRequest, quoteStreet, routeAddressComplete, routeMode])

  const deliveryFee =
    deliveryMethod === 'delivery' ? (deliveryQuote?.deliveryFee ?? 0) : 0
  const subtotal = fromCents(
    resolvedItems.reduce((sum, item) => sum + toCents(item.subtotal), 0),
  )
  const estimatedTotal = fromCents(
    toCents(subtotal) +
      (deliveryMethod === 'delivery' ? toCents(deliveryFee) : 0),
  )
  const campaignDiscount = appliedCoupon?.discount ?? 0
  const checkoutTotal = fromCents(
    Math.max(0, toCents(estimatedTotal) - toCents(campaignDiscount)),
  )
  const count = resolvedItems.reduce((sum, item) => sum + item.quantity, 0)
  const deliveryReady =
    deliveryState === 'ready' && Boolean(deliveryQuote?.available)

  const orderPayload = useMemo(
    () => ({
      customer,
      items: resolvedItems.map((item) => ({
        id: item.cartKey,
        productId: item.id,
        name: item.name,
        optionId: item.optionId,
        extraIds: item.selectedExtras.map((extra) => extra.id),
        quantity: item.quantity,
        unit_price: item.unitPrice,
      })),
      delivery_method: deliveryMethod,
      deliveryType: deliveryMethod,
      neighborhood:
        deliveryMethod === 'delivery' ? customer.neighborhood : '',
      delivery_fee: deliveryMethod === 'delivery' ? deliveryFee : 0,
      payment_method: paymentMethod,
      subtotal,
      total: checkoutTotal,
      notes,
      reward_code: rewardCode.trim().toUpperCase(),
      campaign_code: appliedCoupon
        ? campaignCode.trim().toUpperCase()
        : '',
      address_label: addressLabel.trim() || 'Casa',
    }),
    [
      customer,
      deliveryFee,
      deliveryMethod,
      checkoutTotal,
      appliedCoupon,
      addressLabel,
      campaignCode,
      notes,
      paymentMethod,
      rewardCode,
      resolvedItems,
      subtotal,
    ],
  )
  const fingerprint = JSON.stringify(orderPayload)
  const activeSession =
    session?.fingerprint === fingerprint ? session : null

  useEffect(() => {
    if (!session || activeSession || paymentSubmitting) return
    setSession(null)
    setPaymentResult(null)
    setCheckoutState('idle')
    setMessage('')
    setStep('bag')
  }, [activeSession, paymentSubmitting, session])

  const isCheckout = step === 'checkout' && count > 0
  const isSubmitting = checkoutState === 'creating'
  const checkoutTitle = activeSession
    ? paymentMethod === 'online' ? 'Pagamento' : 'Pedido confirmado'
    : isCheckout ? 'Entrega e pagamento' : 'Sua sacola'
  const canFinalize =
    settings.features.orderingEnabled &&
    availablePaymentMethods.includes(paymentMethod) &&
    storeHours.isOpen &&
    Boolean(resolvedItems.length) &&
    subtotal >= settings.minimumOrder &&
    deliveryReady &&
    checkoutState !== 'creating' &&
    !activeSession

  useEffect(() => {
    setAppliedCoupon(null)
    setCouponState('idle')
    setCouponMessage('')
  }, [subtotal, deliveryFee])

  async function applyCampaignCoupon() {
    const code = campaignCode.trim().toUpperCase()
    if (!code) {
      setCouponState('error')
      setCouponMessage('Digite o código da campanha.')
      return
    }
    setCouponState('validating')
    setCouponMessage('')
    try {
      const response = await fetch('/api/campaigns/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, subtotal, deliveryFee }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(data.error ?? 'Não foi possível validar este cupom.')
      }
      setCampaignCode(code)
      setAppliedCoupon(data.coupon)
      setCouponState('applied')
      setCouponMessage(
        `${data.coupon.campaignName}: você economizou ${formatCurrency(data.coupon.discount)}.`,
      )
    } catch (error) {
      setAppliedCoupon(null)
      setCouponState('error')
      setCouponMessage(
        error instanceof Error ? error.message : 'Cupom inválido.',
      )
    }
  }

  function getWhatsappMessage(finalTotal: number, orderId: string) {
    const orderCode = orderId.slice(0, 8).toUpperCase()
    const items = resolvedItems
      .map((item) => {
        const option = item.optionLabel ? ` (${item.optionLabel})` : ''
        const extras = item.selectedExtras.length
          ? ` + ${item.selectedExtras.map((extra) => extra.label).join(', ')}`
          : ''
        return `${item.quantity}x ${item.name}${option}${extras}`
      })
      .join('\n')
    const complement = customer.complement.trim()
      ? ` - ${customer.complement.trim()}`
      : ''

    return `Olá! Quero acompanhar o pedido *#${orderCode}*.

*Itens*
${items}

*Entrega*
${customer.name}
${customer.address}, ${customer.number}${complement} - ${customer.neighborhood}

*Pagamento:* ${paymentLabels[paymentMethod]}
*Total:* ${formatCurrency(finalTotal)}

*Status do pedido:* ${getTrackingUrl(orderId)}`
  }

  function updateCustomer(field: keyof typeof customer, value: string) {
    setCustomer((current) => ({ ...current, [field]: value }))
    if (
      field === 'address' ||
      field === 'number' ||
      field === 'neighborhood' ||
      field === 'complement'
    ) {
      setSelectedAddressId('')
    }
    setMessage('')
    if (routeMode && (field === 'address' || field === 'number' || field === 'neighborhood')) {
      resetRouteQuote()
    }
  }

  function resetRouteQuote() {
    setQuoteRequest(null)
    setQuoteResult(null)
    setDeliveryState('idle')
    setDeliveryError('')
  }

  function selectSavedAddress(address: SavedAddress) {
    const localPhone = address.phone.replace(/^55(?=\d{10,11}$)/, '')
    setSelectedAddressId(address.id)
    setAddressLabel(address.label || 'Casa')
    setUnsupportedNeighborhood(false)
    setDeliveryError('')
    if (routeMode) resetRouteQuote()
    setCustomer((current) => ({
      ...current,
      name: address.recipientName || current.name,
      phone: localPhone ? formatPhone(localPhone) : current.phone,
      address: address.address,
      number: address.number,
      neighborhood: address.neighborhood,
      complement: address.complement || '',
    }))
  }

  function useAnotherAddress() {
    setSelectedAddressId('')
    setAddressLabel('Novo endereço')
    setUnsupportedNeighborhood(false)
    setDeliveryError('')
    if (routeMode) resetRouteQuote()
    setCustomer((current) => ({
      ...current,
      address: '',
      number: '',
      neighborhood: '',
      complement: '',
    }))
  }

  function validateCheckout(requireEmail: boolean) {
    if (!settings.features.orderingEnabled) {
      throw new Error('Os pedidos online estão temporariamente desativados.')
    }
    if (!availablePaymentMethods.includes(paymentMethod)) {
      throw new Error('Escolha uma forma de pagamento disponível.')
    }
    if (!storeHours.isOpen) {
      throw new Error(`A loja esta fechada agora. ${storeHours.detail}.`)
    }
    if (!resolvedItems.length) throw new Error('Adicione produtos ao carrinho.')
    if (!customer.name.trim()) throw new Error('Informe seu nome.')
    if (customer.phone.replace(/\D/g, '').length < 10) {
      throw new Error('Informe um WhatsApp válido.')
    }
    if (
      requireEmail &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)
    ) {
      throw new Error('Informe um e-mail válido para o pagamento.')
    }
    if (
      deliveryMethod === 'delivery' &&
      (!customer.address.trim() ||
        !customer.number.trim() ||
        !customer.neighborhood.trim())
    ) {
      throw new Error('Preencha endereço, número e bairro.')
    }
    if (deliveryMethod === 'delivery' && !deliveryReady) {
      throw new Error(
        deliveryError || (routeMode ? 'Calcule a entrega para continuar.' : 'Selecione um bairro atendido para continuar.'),
      )
    }
  }

  async function submitOrder(requireEmail: boolean) {
    if (checkoutSubmissionInFlight.current) return null
    checkoutSubmissionInFlight.current = true
    setCheckoutState('creating')
    setMessage('')
    setPaymentResult(null)

    try {
      validateCheckout(requireEmail)
      trackMetaEvent('InitiateCheckout', {
        content_ids: resolvedItems.map((item) => item.id),
        content_type: 'product',
        contents: resolvedItems.map((item) => ({
          id: item.id,
          quantity: item.quantity,
          item_price: item.unitPrice,
        })),
        currency: 'BRL',
        num_items: count,
        value: checkoutTotal,
      })
      const response = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...orderPayload, delivery_quote_token: deliveryQuote?.quoteToken }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        if (data.code === 'CUSTOMER_LOGIN_REQUIRED') onLoginRequest()
        if (data.code === 'DELIVERY_QUOTE_INVALID') {
          setQuoteResult(null)
          setQuoteRequest(null)
          setDeliveryState('idle')
          setDeliveryError('O frete precisa ser atualizado. Calcule a entrega novamente.')
          setDeliveryConfigRevision((current) => current + 1)
        }
        throw new Error(data.error ?? 'Não foi possível criar o pedido.')
      }

      saveGuestCustomer({ name: customer.name, phone: customer.phone })

      return data as {
        order_id: string
        total: number
        user?: CustomerUser
      }
    } catch (error) {
      setCheckoutState('error')
      setMessage(
        error instanceof Error ? error.message : 'Não foi possível criar o pedido.',
      )
      return null
    } finally {
      checkoutSubmissionInFlight.current = false
    }
  }

  async function createCheckoutOrder() {
    const data = await submitOrder(true)
    if (!data) return

    setSession({
      orderId: data.order_id,
      total: data.total,
      fingerprint,
    })
    setCheckoutState('paying')
    if (data.user) onCustomerAccount(data.user)
  }

  async function createOfflineOrder() {
    try {
      validateCheckout(false)
    } catch (error) {
      setCheckoutState('error')
      setMessage(
        error instanceof Error ? error.message : 'Não foi possível criar o pedido.',
      )
      return
    }

    const data = await submitOrder(false)
    if (!data) return

    setCheckoutState('success')
    setSession({
      orderId: data.order_id,
      total: data.total,
      fingerprint,
    })
    if (data.user) onCustomerAccount(data.user)
    trackMetaPurchaseOnce(data.order_id, {
      content_ids: resolvedItems.map((item) => item.id),
      content_type: 'product',
      contents: resolvedItems.map((item) => ({
        id: item.id,
        quantity: item.quantity,
        item_price: item.unitPrice,
      })),
      currency: 'BRL',
      num_items: count,
      order_id: data.order_id,
      value: data.total,
    })
    setMessage(
      'Pedido registrado com sucesso! Escolha abaixo como deseja acompanhar.',
    )
  }

  function handlePaymentResult(result: PaymentResult) {
    if (
      result.status === 'rejected' ||
      result.status === 'cancelled' ||
      result.status === 'refunded'
    ) {
      setPaymentResult(result)
      setCheckoutState('error')
      setMessage(
        'Pagamento não aprovado. Revise os dados e tente novamente.',
      )
      return
    }

    setPaymentResult(result)
    if (result.status === 'approved') {
      trackMetaPurchaseOnce(result.order_id, {
        content_ids: resolvedItems.map((item) => item.id),
        content_type: 'product',
        contents: resolvedItems.map((item) => ({
          id: item.id,
          quantity: item.quantity,
          item_price: item.unitPrice,
        })),
        currency: 'BRL',
        num_items: count,
        order_id: result.order_id,
        value: activeSession?.total ?? checkoutTotal,
      })
      setCheckoutState('success')
      setMessage('Pagamento aprovado! Seu pedido já foi confirmado.')
      window.location.assign(`/pedido/${result.order_id}`)
      return
    }

    setCheckoutState('paying')
    setMessage(
      result.point_of_interaction?.transaction_data
        ? 'Pix criado. Faça o pagamento e acompanhe a confirmação abaixo.'
        : 'Pagamento em processamento. Acompanhe o status do pedido.',
    )
  }

  useEffect(() => {
    if (!activeSession || !paymentResult?.order_id || checkoutState !== 'paying') return

    const interval = window.setInterval(async () => {
      try {
        const response = await fetch(`/api/orders/${paymentResult.order_id}`)
        if (!response.ok) return
        const order = await response.json()
        if (order.status === 'paid') {
          window.location.assign(`/pedido/${paymentResult.order_id}`)
        }
      } catch {
        // A consulta seguinte tenta novamente sem interromper o checkout.
      }
    }, 5_000)

    return () => window.clearInterval(interval)
  }, [activeSession, checkoutState, paymentResult])

  const handlePaymentError = useCallback((errorMessage: string) => {
    setCheckoutState('error')
    setMessage(errorMessage)
  }, [])

  const transactionData =
    checkoutState === 'paying' ? paymentResult?.point_of_interaction?.transaction_data : null
  const pixCode = transactionData?.qr_code ?? ''

  async function copyPixCode() {
    if (!pixCode) return
    await navigator.clipboard.writeText(pixCode)
    setCopied(true)
  }

  function changeStep(nextStep: 'bag' | 'checkout') {
    setStep(nextStep)
    setMessage('')
    scrollAreaRef.current?.scrollTo(0, 0)
    closeButtonRef.current?.focus()
  }

  useEffect(() => {
    if (activeSession && isOpen) scrollAreaRef.current?.scrollTo(0, 0)
  }, [activeSession, isOpen])

  return (
    <>
      {showTrigger && count > 0 && !isOpen ? (
        <button
          type="button"
          className="cart-bottomBar"
          aria-label={`Ver sacola com ${count} itens`}
          onClick={onOpen}
        >
          <span className="cart-bottomIcon"><FiShoppingBag /></span>
          <span className="cart-bottomCopy">
            <small>{count} {count === 1 ? 'item' : 'itens'}</small>
            <strong>Ver sacola</strong>
          </span>
          <b>{formatCurrency(subtotal)}</b>
          <FiArrowRight />
        </button>
      ) : null}

      {isOpen ? <div className="cart-overlay is-open">
        <button
          type="button"
          className="cart-backdrop"
          aria-label="Fechar carrinho"
          tabIndex={-1}
          disabled={drawerBusy}
          onClick={onClose}
        />
        <aside
          className="cart-drawer"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cart-title"
        >
          <div className="cart-header">
            <div>
              {isCheckout && !activeSession ? (
                <button type="button" className="premium-back" disabled={isSubmitting} onClick={() => changeStep('bag')}>
                  <FiArrowLeft aria-hidden="true" /> Voltar à sacola
                </button>
              ) : <p className="menu-panel-label">Encanto do Vale</p>}
              <h3 id="cart-title">{checkoutTitle}</h3>
            </div>
            <button type="button" className="cart-close" ref={closeButtonRef} aria-label="Fechar sacola" disabled={drawerBusy} onClick={onClose}>
              <FiX aria-hidden="true" />
            </button>
          </div>

          <div className="cart-scrollArea" ref={scrollAreaRef}>
            {!isCheckout ? <>
            <div className="cart-body">
              {resolvedItems.length ? (
                resolvedItems.map((item) => (
                  <article className="cart-item" key={item.cartKey}>
                    <div className="cart-item-copy">
                      <strong>{item.name}</strong>
                      {item.optionLabel ? <span>{item.optionLabel}</span> : null}
                      {item.selectedExtras.length ? (
                        <span>
                          Adicionais:{' '}
                          {item.selectedExtras.map((extra) => extra.label).join(', ')}
                        </span>
                      ) : null}
                      <small>
                        {formatCurrency(item.subtotal)}
                      </small>
                    </div>
                    <div className="cart-item-controls">
                      <button
                        type="button"
                        aria-label={item.quantity === 1 ? `Remover ${item.name}` : `Diminuir quantidade de ${item.name}`}
                        onClick={() =>
                          onUpdateQuantity(
                            item.id,
                            item.optionId,
                            item.quantity - 1,
                            item.selectedExtras.map((extra) => extra.id),
                          )
                        }
                      >
                        −
                      </button>
                      <span>{item.quantity}</span>
                      <button
                        type="button"
                        aria-label={`Aumentar quantidade de ${item.name}`}
                        onClick={() =>
                          onUpdateQuantity(
                            item.id,
                            item.optionId,
                            item.quantity + 1,
                            item.selectedExtras.map((extra) => extra.id),
                          )
                        }
                      >
                        +
                      </button>
                    </div>
                  </article>
                ))
              ) : (
                <div className="cart-empty">
                  <FiShoppingBag aria-hidden="true" />
                  <strong>Sua sacola está vazia</strong>
                  <p>Escolha seus favoritos no cardápio.</p>
                </div>
              )}
            </div>

              <button
                type="button"
                className="cart-addMoreItems"
                onClick={onClose}
              >
                {count ? <><FiPlus aria-hidden="true" /> Adicionar mais itens</> : 'Ver cardápio'}
              </button>
            </> : null}

            {isCheckout ? <div className="cart-footer">
              {!activeSession ? (
              <fieldset className="premium-checkout-fields" disabled={isSubmitting} aria-label="Dados do pedido">
              <div className="cart-checkoutBox">
                <section className="cart-formSection">
                  <div className="cart-formSectionHeading">
                    <span><FiCreditCard aria-hidden="true" /></span>
                    <div>
                      <strong>Forma de pagamento</strong>
                    </div>
                  </div>
                  <div className="cart-paymentChoice">
                    {availablePaymentMethods.map((method) => (
                      <button
                        type="button"
                        className={paymentMethod === method ? 'is-active' : ''}
                        aria-pressed={paymentMethod === method}
                        key={method}
                        onClick={() => setPaymentMethod(method)}
                      >
                        {paymentLabels[method]}
                      </button>
                    ))}
                  </div>
                </section>

                <section className="cart-formSection">
                  <div className="cart-formSectionHeading">
                    <span><FiMapPin aria-hidden="true" /></span>
                    <div>
                      <strong>Contato e entrega</strong>
                    </div>
                  </div>
                  <div className="cart-customerGrid">
                  <label>
                    <span>Nome *</span>
                    <input
                      placeholder="Seu nome"
                      value={customer.name}
                      onChange={(event) =>
                        updateCustomer('name', event.target.value)
                      }
                      autoComplete="name"
                    />
                  </label>
                  <label>
                    <span>WhatsApp *</span>
                    <input
                      placeholder="(87) 99999-9999"
                      value={customer.phone}
                      onChange={(event) =>
                        updateCustomer('phone', formatPhone(event.target.value))
                      }
                      inputMode="tel"
                      autoComplete="tel"
                    />
                  </label>
                  {paymentMethod === 'online' ? (
                    <label className="cart-fieldWide">
                      <span>E-mail *</span>
                      <input
                        type="email"
                        placeholder="voce@exemplo.com"
                        value={customer.email}
                        onChange={(event) =>
                          updateCustomer('email', event.target.value)
                        }
                      />
                    </label>
                  ) : null}
                  {deliveryMethod === 'delivery' ? (
                    <>
                      {customerAccount ? (
                        <div className="cart-savedAddresses cart-fieldWide">
                          <div className="cart-savedAddressesHeader">
                            <div>
                              <FiMapPin />
                              <span>
                                <strong>Endereços salvos</strong>
                                <small>Escolha um endereço ou informe outro</small>
                              </span>
                            </div>
                            <button type="button" onClick={useAnotherAddress}>
                              <FiPlus />
                              Outro endereço
                            </button>
                          </div>
                          {addressesState === 'loading' ? (
                            <p>Carregando seus endereços…</p>
                          ) : null}
                          {addressesState === 'error' ? (
                            <p className="is-error">
                              Não foi possível carregar os endereços. Você ainda
                              pode preencher os campos abaixo.
                            </p>
                          ) : null}
                          {savedAddresses.length ? (
                            <div className="cart-savedAddressList">
                              {savedAddresses.map((savedAddress) => (
                                <button
                                  type="button"
                                  key={savedAddress.id}
                                  className={
                                    selectedAddressId === savedAddress.id
                                      ? 'is-selected'
                                      : ''
                                  }
                                  aria-pressed={
                                    selectedAddressId === savedAddress.id
                                  }
                                  onClick={() =>
                                    selectSavedAddress(savedAddress)
                                  }
                                >
                                  <span>
                                    <strong>{savedAddress.label}</strong>
                                    {savedAddress.isDefault ? (
                                      <small>Principal</small>
                                    ) : null}
                                  </span>
                                  <b>
                                    {savedAddress.address}, {savedAddress.number}
                                  </b>
                                  <em>{savedAddress.neighborhood}</em>
                                  {selectedAddressId === savedAddress.id ? (
                                    <FiCheck aria-hidden="true" />
                                  ) : null}
                                </button>
                              ))}
                            </div>
                          ) : addressesState === 'idle' ? (
                            <p>
                              Seu primeiro endereço será salvo com segurança
                              depois deste pedido.
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      {customerAccount && !selectedAddressId ? <label className="cart-fieldWide">
                        <span>Nome deste endereço</span>
                        <input
                          placeholder="Ex.: Casa, Trabalho ou Casa da mãe"
                          value={addressLabel}
                          maxLength={30}
                          onChange={(event) => {
                            setAddressLabel(event.target.value)
                            setSelectedAddressId('')
                          }}
                        />
                      </label> : null}
                      <label className="cart-fieldWide">
                        <span>Endereço *</span>
                        <input
                          placeholder="Rua, avenida ou condomínio"
                          autoComplete="address-line1"
                          value={customer.address}
                          onChange={(event) =>
                            updateCustomer('address', event.target.value)
                          }
                        />
                      </label>
                      <label>
                        <span>Número *</span>
                        <input
                          placeholder="Nº"
                          value={customer.number}
                          onChange={(event) =>
                            updateCustomer('number', event.target.value)
                          }
                        />
                      </label>
                      <label>
                        <span>Bairro *</span>
                        {routeMode ? (
                          <input placeholder="Ex.: Areia Branca" value={customer.neighborhood}
                            onChange={(event) => updateCustomer('neighborhood', event.target.value)} />
                        ) : <select
                          value={
                            unsupportedNeighborhood
                              ? '__unsupported__'
                              : customer.neighborhood
                          }
                          disabled={deliveryState === 'loading-zones'}
                          onChange={(event) =>
                            {
                              const value = event.target.value
                              if (value === '__unsupported__') {
                                setUnsupportedNeighborhood(true)
                                setQuoteResult(null)
                                setDeliveryError(
                                  'Esse bairro ainda não está disponível para entrega. Chame no WhatsApp para consultar.',
                                )
                                updateCustomer('neighborhood', '')
                                return
                              }
                              setUnsupportedNeighborhood(false)
                              setDeliveryError('')
                              updateCustomer('neighborhood', value)
                            }
                          }
                        >
                          <option value="">
                            {deliveryState === 'loading-zones'
                              ? 'Carregando bairros…'
                              : 'Selecione o bairro'}
                          </option>
                          {deliveryZones.map((zone) => (
                            <option
                              key={zone.neighborhood}
                              value={zone.neighborhood}
                            >
                              {zone.neighborhood} -{' '}
                              {zone.deliveryFee === 0
                                ? 'Grátis'
                                : zone.formattedDeliveryFee}
                            </option>
                          ))}
                          <option value="__unsupported__">
                            Meu bairro não está na lista
                          </option>
                        </select>}
                      </label>
                      {routeMode ? <div className="checkout-route cart-fieldWide">
                        <div className="checkout-route-heading">
                          <FiMapPin aria-hidden="true" />
                          <div><strong>Frete por rota</strong><small>Entrega em Petrolina – PE</small></div>
                          {deliveryReady ? <b>{formatCurrency(deliveryFee)}</b> : null}
                        </div>
                        <div aria-live="polite">
                          {deliveryState === 'calculating' ? <p>Calculando o trajeto…</p> : null}
                          {deliveryReady ? <p>
                            <strong>{deliveryQuote?.distanceKm?.toLocaleString('pt-BR', { maximumFractionDigits: 3 })} km de rota estimada</strong>
                            {' · '}Faixa até {deliveryQuote?.tierMaxKm?.toLocaleString('pt-BR')} km
                          </p> : null}
                          {deliveryReady ? <p>Trajeto de moto sugerido pelo Google Maps (beta).</p> : null}
                          {deliveryReady && deliveryQuote?.matchedAddress ? <p>
                            Endereço localizado: {deliveryQuote.matchedAddress}
                          </p> : null}
                          {deliveryError ? <p className="checkout-route-error">{deliveryError}</p> : null}
                        </div>
                        {!deliveryReady ? <>
                          <p>Informe rua, número e bairro. Usamos somente esses dados no Google Maps para calcular o trajeto.</p>
                          <button type="button" disabled={!routeAddressComplete || deliveryState === 'calculating'} onClick={() => {
                            setDeliveryError('')
                            setDeliveryState('calculating')
                            setQuoteRequest({ key: deliveryKey })
                          }}>Calcular entrega</button>
                        </> : null}
                      </div> : <div className="cart-deliveryFeedback cart-fieldWide" aria-live="polite">
                        {deliveryState === 'calculating' ? (
                          <span>Calculando a taxa de entrega…</span>
                        ) : null}
                        {deliveryQuote?.available ? (
                          <span className="is-success">
                            Distância aproximada: {deliveryQuote.distanceKm} km
                            {' · '}
                            {deliveryFee === 0
                              ? 'Entrega grátis'
                              : `Taxa: ${formatCurrency(deliveryFee)}`}
                          </span>
                        ) : null}
                        {deliveryError ? (
                          <span className="is-error">{deliveryError}</span>
                        ) : null}
                      </div>}
                      <label className="cart-fieldWide">
                        <span>Complemento</span>
                        <input
                          placeholder="Apartamento, bloco ou referência"
                          value={customer.complement}
                          onChange={(event) =>
                            updateCustomer('complement', event.target.value)
                          }
                        />
                      </label>
                    </>
                  ) : null}
                  <details className="premium-optional cart-fieldWide">
                    <summary>Adicionar observações</summary>
                  <label>
                    <span>Observações</span>
                    <textarea
                      rows={3}
                      placeholder="Alguma orientação para o preparo ou entrega?"
                      value={notes}
                      onChange={(event) => setNotes(event.target.value)}
                    />
                  </label>
                  </details>
                  <p className="cart-privacyNotice cart-fieldWide">
                    <FiLock aria-hidden="true" /> Pagamentos online processados pelo Mercado Pago.{' '}
                    <a href="/privacidade">Ver privacidade</a>
                  </p>
                  </div>
                </section>
                {customerAccount ? (
                  <details className="cart-formSection cart-campaignCode premium-optional">
                    <summary><FiTag aria-hidden="true" /> {appliedCoupon ? `Cupom ${appliedCoupon.code} aplicado` : 'Adicionar cupom'}</summary>
                    <div className="cart-couponInput">
                      <label>
                        <span>Código do cupom</span>
                        <input
                          value={campaignCode}
                          onChange={(event) => {
                            setCampaignCode(event.target.value.toUpperCase())
                            setAppliedCoupon(null)
                            setCouponState('idle')
                            setCouponMessage('')
                          }}
                          placeholder="EX.: DESCONTO10"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={couponState === 'validating' || !campaignCode.trim()}
                        onClick={applyCampaignCoupon}
                      >
                        {couponState === 'validating' ? 'Validando…' : 'Aplicar'}
                      </button>
                    </div>
                    {couponMessage ? (
                      <p className={`cart-couponMessage is-${couponState}`}>
                        {couponMessage}
                      </p>
                    ) : null}
                  </details>
                ) : null}
                {customerAccount ? (
                  <details className="cart-formSection cart-loyaltyCode premium-optional">
                    <summary>{rewardCode ? 'Código de recompensa informado' : 'Usar recompensa'}</summary>
                    <label>
                      <span>Código do resgate</span>
                      <input
                        value={rewardCode}
                        onChange={(event) => setRewardCode(event.target.value.toUpperCase())}
                        placeholder="DOCE-XXXXXXXX"
                      />
                    </label>
                  </details>
                ) : null}
              </div>
              </fieldset>
              ) : null}

              <div className="cart-orderSummary">
                {!activeSession && !storeHours.isOpen ? (
                  <div className="cart-closedNotice">
                    <strong>Loja fechada agora</strong>
                    <span>{storeHours.detail}</span>
                  </div>
                ) : null}
                {!activeSession && !settings.features.orderingEnabled ? (
                  <div className="cart-closedNotice">
                    <strong>Pedidos online pausados</strong>
                    <span>A loja desativou temporariamente o recebimento de novos pedidos.</span>
                  </div>
                ) : null}
                {!activeSession && settings.minimumOrder > 0 && subtotal < settings.minimumOrder ? (
                  <div className="cart-minimumNotice">
                    <strong>Pedido mínimo de {formatCurrency(settings.minimumOrder)}</strong>
                    <span>Adicione mais {formatCurrency(settings.minimumOrder - subtotal)} em produtos.</span>
                  </div>
                ) : null}
                <div>
                  <span>Subtotal</span>
                  <span>{formatCurrency(subtotal)}</span>
                </div>
                <div>
                  <span>Entrega</span>
                  <span>
                    {deliveryState === 'calculating'
                      ? 'Calculando...'
                      : deliveryReady
                        ? formatCurrency(deliveryFee)
                        : routeMode ? 'Calcule a entrega' : 'Selecione o bairro'}
                  </span>
                </div>
                {campaignDiscount > 0 ? (
                  <div className="cart-discountLine">
                    <span>Cupom {appliedCoupon?.code}</span>
                    <strong>- {formatCurrency(campaignDiscount)}</strong>
                  </div>
                ) : null}
                <div className="cart-total">
                  <span>{activeSession || deliveryReady ? 'Total' : 'Total parcial'}</span>
                  <strong>
                    {formatCurrency(activeSession?.total ?? checkoutTotal)}
                  </strong>
                </div>
              </div>

              {paymentMethod === 'online' && !activeSession ? (
                <button
                  type="button"
                  className="cart-onlineButton"
                  disabled={!canFinalize}
                  onClick={createCheckoutOrder}
                >
                  {checkoutState === 'creating'
                    ? 'Criando pedido…'
                    : 'Ir para pagamento'}
                </button>
              ) : null}

              {paymentMethod === 'online' && activeSession && !paymentResult ? (
                <Suspense fallback={<p>Carregando pagamento seguro…</p>}>
                  <PaymentBrick
                    amount={activeSession.total}
                    orderId={activeSession.orderId}
                    customer={{ email: customer.email }}
                    onSubmitting={setPaymentSubmitting}
                    onResult={handlePaymentResult}
                    onError={handlePaymentError}
                  />
                </Suspense>
              ) : null}

              {transactionData ? (
                <div className="cart-pixBox">
                  <strong>Aguardando pagamento Pix</strong>
                  {transactionData.qr_code_base64 ? (
                    <img
                      className="cart-pixQr"
                      src={`data:image/png;base64,${transactionData.qr_code_base64}`}
                      alt="QR Code do Pix"
                    />
                  ) : null}
                  {pixCode ? <textarea readOnly rows={4} value={pixCode} /> : null}
                  <div className="cart-pixActions">
                    {pixCode ? (
                      <button type="button" onClick={copyPixCode}>
                        {copied ? 'Código copiado' : 'Copiar Pix'}
                      </button>
                    ) : null}
                    <a href={`/pedido/${paymentResult?.order_id}`}>
                      Consultar pedido
                    </a>
                  </div>
                </div>
              ) : null}

              {message ? (
                <p
                  className={
                    checkoutState === 'error'
                      ? 'cart-checkoutError'
                      : 'cart-checkoutHint'
                  }
                  aria-live="polite"
                >
                  {message}
                </p>
              ) : null}

              {paymentResult && checkoutState === 'error' ? (
                <button type="button" className="cart-onlineButton" onClick={() => {
                  setSession(null)
                  setPaymentResult(null)
                  setCheckoutState('idle')
                  changeStep('checkout')
                }}>Revisar e tentar novamente</button>
              ) : null}

              {paymentResult && checkoutState !== 'error' && !transactionData ? (
                <div className="cart-postOrderActions">
                  <a
                    className="cart-onlineButton"
                    href={`/pedido/${paymentResult.order_id}`}
                  >
                    Ver status do pedido
                  </a>
                </div>
              ) : null}

              {paymentMethod !== 'online' &&
              checkoutState === 'success' &&
              activeSession ? (
                <div className="cart-postOrderActions">
                  <a
                    className="cart-onlineButton"
                    href={`/pedido/${activeSession.orderId}`}
                  >
                    Ver status e detalhes do pedido
                  </a>
                  <a
                    className="cart-whatsappButton cart-whatsappButton--secondary"
                    href={buildWhatsappLink(
                      whatsappPhone,
                      getWhatsappMessage(activeSession.total, activeSession.orderId),
                    )}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Acompanhar pedido pelo WhatsApp
                  </a>
                </div>
              ) : null}

              {paymentMethod !== 'online' && !activeSession ? (
                <button
                  type="button"
                  className="cart-whatsappButton"
                  disabled={!canFinalize}
                  onClick={createOfflineOrder}
                >
                  {checkoutState === 'creating'
                    ? 'Registrando pedido…'
                    : 'Registrar pedido'}
                </button>
              ) : null}
            </div> : null}
          </div>
          {!isCheckout && count > 0 ? (
            <div className="premium-bag-footer">
              <div><span>Subtotal</span><strong>{formatCurrency(subtotal)}</strong></div>
              <button className="cart-onlineButton" type="button" onClick={() => changeStep('checkout')}>Continuar pedido</button>
            </div>
          ) : null}
        </aside>
      </div> : null}
    </>
  )
}
