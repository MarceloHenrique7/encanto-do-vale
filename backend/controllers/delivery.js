import {
  formatCurrencyBRL,
  listDeliveryZones,
  validateDeliveryZone,
} from '../utils/deliveryFee.js'
import { getStoreSettings } from '../services/store-settings.js'
import { normalizeDeliveryPricing } from '../config/deliveryPricing.js'
import { calculateRouteDelivery } from '../services/delivery-route.js'

export async function getDeliveryZones(_request, response) {
  const { deliveryPricing } = await getStoreSettings()
  return response.json({
    calculationMode: deliveryPricing.mode,
    zones: deliveryPricing.mode === 'fixed-zones' ? listDeliveryZones() : [],
  })
}

export async function postCalculateDelivery(request, response) {
  const { deliveryPricing } = await getStoreSettings()
  const deliveryType =
    request.body?.deliveryType ?? request.body?.delivery_type ?? 'delivery'

  if (deliveryType === 'pickup') {
    return response.json({
      available: true,
      deliveryType: 'pickup',
      distanceKm: 0,
      deliveryFee: 0,
      formattedDeliveryFee: formatCurrencyBRL(0),
    })
  }

  response.setHeader('Cache-Control', 'no-store')
  const result = deliveryPricing.mode === 'route'
    ? await calculateRouteDelivery(request.body, deliveryPricing)
    : validateDeliveryZone(request.body?.neighborhood)
  if (!result.available) {
    return response.json(result)
  }

  return response.json({
    ...result,
    deliveryType: 'delivery',
    formattedDeliveryFee: formatCurrencyBRL(result.deliveryFee),
  })
}

export async function postPreviewDelivery(request, response) {
  let pricing
  try {
    pricing = normalizeDeliveryPricing({ ...request.body?.pricing, mode: 'route' })
  } catch (error) {
    return response.status(400).json({ available: false, message: error.message })
  }
  response.setHeader('Cache-Control', 'no-store')
  return response.json(await calculateRouteDelivery(request.body?.customerAddress, pricing, { issueQuote: false }))
}
