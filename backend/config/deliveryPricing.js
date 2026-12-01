export const referenceDeliveryTiers = [
  [1, 6], [2, 7], [3, 8], [4, 9], [5, 10], [6, 11], [7, 12],
  [8, 13], [9, 14], [9.9, 15], [10, 16], [11, 17], [12, 18], [13, 19], [14, 23.5],
].map(([maxKm, fee]) => ({ maxKm, fee }))

export const defaultDeliveryPricing = {
  mode: 'fixed-zones',
  origin: null,
  tiers: referenceDeliveryTiers,
}

export const deliveryAdjustmentBasisPoints = 150

export function adjustDeliveryFee(baseFee) {
  const baseCents = Math.round(baseFee * 100)
  return Math.round(baseCents * (10_000 + deliveryAdjustmentBasisPoints) / 10_000) / 100
}

export function canUseDeliveryRoutes() {
  return Boolean(process.env.GOOGLE_MAPS_SERVER_KEY?.trim()) &&
    (process.env.SESSION_SECRET?.trim().length ?? 0) >= 24
}

export function normalizeDeliveryPricing(input = defaultDeliveryPricing) {
  if (!input || !['fixed-zones', 'route'].includes(input.mode)) {
    throw new Error('Escolha um modo de cálculo de entrega.')
  }

  const { mode } = input
  const origin = input.origin ?? null
  if (origin && (
    !Number.isFinite(origin.latitude) || Math.abs(origin.latitude) > 90 ||
    !Number.isFinite(origin.longitude) || Math.abs(origin.longitude) > 180 ||
    (origin.latitude === 0 && origin.longitude === 0)
  )) {
    throw new Error('Confira a latitude e a longitude da loja.')
  }
  if (mode === 'route' && !origin) throw new Error('Informe a localização exata da loja.')

  if (!Array.isArray(input.tiers) || !input.tiers.length || input.tiers.length > 40) {
    throw new Error('Cadastre de 1 a 40 faixas de entrega.')
  }
  let previousMax = 0
  const tiers = input.tiers.map((tier) => {
    const { maxKm, fee } = tier ?? {}
    if (!Number.isFinite(maxKm) || maxKm <= previousMax || maxKm > 100 ||
      Math.abs(maxKm * 10 - Math.round(maxKm * 10)) > 1e-8 ||
      !Number.isFinite(fee) || fee < 0 || fee > 1000) {
      throw new Error('Use limites de distância crescentes, com até uma casa decimal, e taxas válidas.')
    }
    previousMax = maxKm
    return { maxKm, fee: Math.round(fee * 100) / 100 }
  })
  return { mode, origin: origin && { latitude: origin.latitude, longitude: origin.longitude }, tiers }
}

export function findDeliveryTier(tiers, distanceMeters) {
  return tiers.find(({ maxKm }) => distanceMeters <= Math.round(maxKm * 1000))
}
