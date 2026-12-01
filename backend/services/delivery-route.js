import { createHmac, timingSafeEqual } from 'node:crypto'

import { adjustDeliveryFee, canUseDeliveryRoutes, deliveryAdjustmentBasisPoints, findDeliveryTier } from '../config/deliveryPricing.js'

const unavailableMessage = 'O cálculo de rota está indisponível agora. Tente novamente ou consulte a loja.'
const invalidAddressMessage = 'Não localizamos esse endereço em Petrolina. Confira a rua, o número e o bairro.'
const quoteLifetimeMs = 15 * 60_000

function clean(value, length) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, length)
}

function normalize(value) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}

function addressDetails(input) {
  return {
    address: clean(input?.address, 160),
    number: clean(input?.number, 20),
    neighborhood: clean(input?.neighborhood, 80),
  }
}

async function fetchJson(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(4500) })
  if (!response.ok) throw new Error('Routing provider unavailable')
  return response.json()
}

async function locateAddress(address, key) {
  const params = new URLSearchParams({
    address: `${address.address}, ${address.number}, ${address.neighborhood}, Petrolina - PE`,
    components: 'country:BR',
    language: 'pt-BR',
    key,
  })
  const result = await fetchJson(`https://maps.googleapis.com/maps/api/geocode/json?${params}`)
  if (result.status === 'ZERO_RESULTS') return null
  if (result.status !== 'OK') throw new Error('Geocoding unavailable')

  const matches = (result.results ?? []).filter((entry) => {
    const components = entry.address_components ?? []
    const has = (types, value, field = 'long_name') => components.some((part) =>
      part.types.some((type) => types.includes(type)) && normalize(part[field]) === normalize(value),
    )
    return entry.place_id && !entry.partial_match &&
      ['ROOFTOP', 'RANGE_INTERPOLATED'].includes(entry.geometry?.location_type) &&
      has(['street_number'], address.number) &&
      has(['locality', 'administrative_area_level_2'], 'Petrolina') &&
      has(['administrative_area_level_1'], 'PE', 'short_name') &&
      has(['country'], 'BR', 'short_name')
  })
  if (matches.length !== 1) return null
  return { placeId: matches[0].place_id, matchedAddress: matches[0].formatted_address }
}

function signQuote(payload, address, pricing) {
  return createHmac('sha256', process.env.SESSION_SECRET.trim())
    .update(JSON.stringify(['delivery-route-v1', payload, address, pricing, deliveryAdjustmentBasisPoints]))
    .digest()
}

function pricedRoute(distanceMeters, address, pricing) {
  const tier = findDeliveryTier(pricing.tiers, distanceMeters)
  if (!tier) {
    return {
      available: false,
      message: `Este endereço está fora da área de entrega de até ${pricing.tiers.at(-1).maxKm.toLocaleString('pt-BR')} km.`,
    }
  }
  return {
    available: true,
    neighborhood: address.neighborhood,
    distanceKm: distanceMeters / 1000,
    deliveryFee: adjustDeliveryFee(tier.fee),
    tierMaxKm: tier.maxKm,
  }
}

export async function calculateRouteDelivery(input, pricing, { issueQuote = true } = {}) {
  const address = addressDetails(input)
  if (!address.address || !address.number || !address.neighborhood) {
    return { available: false, message: 'Informe rua, número e bairro para calcular a entrega.' }
  }
  if (!pricing.origin || !canUseDeliveryRoutes()) {
    return { available: false, message: unavailableMessage }
  }

  try {
    const key = process.env.GOOGLE_MAPS_SERVER_KEY.trim()
    const destination = await locateAddress(address, key)
    if (!destination) return { available: false, message: invalidAddressMessage }

    const data = await fetchJson('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': key,
        'X-Goog-FieldMask': 'routes.distanceMeters',
      },
      body: JSON.stringify({
        origin: { location: { latLng: pricing.origin } },
        destination: { placeId: destination.placeId },
        travelMode: 'TWO_WHEELER',
        routingPreference: 'TRAFFIC_UNAWARE',
      }),
    })
    const route = data.routes?.[0]
    if (!route) return { available: false, message: 'Não foi possível traçar uma rota para esse endereço.' }
    const distanceMeters = route.distanceMeters
    if (!Number.isSafeInteger(distanceMeters) || distanceMeters < 0) {
      return { available: false, message: unavailableMessage }
    }
    const routePrice = pricedRoute(distanceMeters, address, pricing)
    if (!routePrice.available) return routePrice
    const result = { ...routePrice, matchedAddress: destination.matchedAddress }
    if (!issueQuote) return result

    const expiresAt = Date.now() + quoteLifetimeMs
    const payload = `${distanceMeters}.${expiresAt}`
    const signature = signQuote(payload, address, pricing).toString('base64url')
    return { ...result, quoteToken: `${payload}.${signature}`, expiresAt }
  } catch {
    return { available: false, message: unavailableMessage }
  }
}

export function verifyRouteDelivery(input, pricing, token) {
  const invalid = { available: false, message: 'O frete precisa ser atualizado. Calcule a entrega novamente.' }
  const match = /^(\d{1,6})\.(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(String(token ?? ''))
  if (!match || !canUseDeliveryRoutes() || Number(match[2]) <= Date.now()) return invalid

  const address = addressDetails(input)
  const received = Buffer.from(match[3], 'base64url')
  const expected = signQuote(`${match[1]}.${match[2]}`, address, pricing)
  if (!timingSafeEqual(received, expected)) return invalid
  return pricedRoute(Number(match[1]), address, pricing)
}
