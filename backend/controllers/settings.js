import { getStoreSettings, saveStoreSettings } from '../services/store-settings.js'
import { adjustDeliveryFee, canUseDeliveryRoutes, deliveryAdjustmentBasisPoints, referenceDeliveryTiers } from '../config/deliveryPricing.js'
import { calculateNeighborhoodFee } from '../utils/deliveryFee.js'

export async function getPublicStoreSettings(_request, response) {
  const settings = await getStoreSettings()
  const fees = settings.deliveryPricing.mode === 'route'
    ? settings.deliveryPricing.tiers.map((tier) => adjustDeliveryFee(tier.fee))
    : settings.deliveryZones.map(calculateNeighborhoodFee)
  return response.json({
    minimumOrder: settings.minimumOrder,
    features: settings.features,
    deliveryMode: settings.deliveryPricing.mode,
    minimumDeliveryFee: fees.length ? Math.min(...fees) : 0,
    weeklyHours: settings.weeklyHours,
  })
}

export async function getAdminStoreSettings(_request, response) {
  return response.json({
    settings: await getStoreSettings(),
    routeConfigured: canUseDeliveryRoutes(),
    referenceDeliveryTiers,
    deliveryAdjustmentBasisPoints,
  })
}

export async function putAdminStoreSettings(request, response) {
  try {
    return response.json({ settings: await saveStoreSettings(request.body) })
  } catch (error) {
    return response.status(400).json({ error: error.message })
  }
}
