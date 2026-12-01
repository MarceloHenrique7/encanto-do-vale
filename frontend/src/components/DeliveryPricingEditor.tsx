import { useState } from 'react'
import { FiMapPin, FiPlus, FiTruck, FiX } from 'react-icons/fi'

import { formatCurrency } from '@/lib/formatters'

export type DeliveryTier = { maxKm: number; fee: number | '' }
export type DeliveryPricing = {
  mode: 'fixed-zones' | 'route'
  origin: { latitude: string | number; longitude: string | number } | null
  tiers: DeliveryTier[]
}

type Preview = { available?: boolean; distanceKm?: number; deliveryFee?: number; message?: string }

export default function DeliveryPricingEditor({ pricing, referenceTiers, routeConfigured, adjustmentBasisPoints, onChange }: {
  pricing: DeliveryPricing
  referenceTiers: DeliveryTier[]
  routeConfigured: boolean
  adjustmentBasisPoints: number
  onChange: (pricing: DeliveryPricing) => void
}) {
  const [simulatedKm, setSimulatedKm] = useState('9.9')
  const [customerAddress, setCustomerAddress] = useState({ address: '', number: '', neighborhood: '' })
  const [preview, setPreview] = useState<{ input: string; result: Preview } | null>(null)
  const [loading, setLoading] = useState(false)
  const { origin, tiers } = pricing
  const lastTier = tiers[tiers.length - 1]
  const maxKm = lastTier?.maxKm ?? 0
  const distance = Number(simulatedKm.replace(',', '.'))
  const matchingTier = simulatedKm.trim() && Number.isFinite(distance) && distance >= 0
    ? tiers.find((tier) => Math.round(distance * 1000) <= Math.round(tier.maxKm * 1000))
    : null
  const previewInput = JSON.stringify({ pricing, customerAddress })
  const result = preview?.input === previewInput ? preview.result : null
  const adjustmentLabel = (adjustmentBasisPoints / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })
  const simulatedFee = matchingTier && matchingTier.fee !== ''
    ? Math.round(Math.round(matchingTier.fee * 100) * (10_000 + adjustmentBasisPoints) / 10_000) / 100
    : null

  function updateTier(index: number, changes: Partial<DeliveryTier>) {
    onChange({ ...pricing, tiers: tiers.map((tier, position) => position === index ? { ...tier, ...changes } : tier) })
  }

  function updateOrigin(field: 'latitude' | 'longitude', value: string) {
    const next = { latitude: '', longitude: '', ...origin, [field]: value }
    onChange({ ...pricing, origin: next.latitude === '' && next.longitude === '' ? null : next })
  }

  async function testRoute() {
    setLoading(true)
    setPreview(null)
    try {
      const response = await fetch('/api/admin/delivery-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pricing: {
            ...pricing,
            origin: {
              latitude: Number(origin?.latitude),
              longitude: Number(origin?.longitude),
            },
          },
          customerAddress,
        }),
      })
      setPreview({ input: previewInput, result: await response.json() })
    } catch {
      setPreview({ input: previewInput, result: { message: 'Não foi possível testar a rota agora.' } })
    } finally {
      setLoading(false)
    }
  }

  return (
    <section className="store-settingsCard delivery-editor">
      <header><div><span><FiTruck aria-hidden="true" /></span><div><h2>Frete e área de entrega</h2><p>Configure como o frete aparece no checkout.</p></div></div></header>
      <div className="delivery-editor-body">
        {adjustmentBasisPoints > 0 ? <p>
          O checkout acrescenta {adjustmentLabel}% sobre os valores-base de entrega.
        </p> : null}
        <fieldset className="delivery-modes">
          <legend>Forma de cobrança</legend>
          <label>
            <input type="radio" name="delivery-mode" checked={pricing.mode === 'fixed-zones'} onChange={() => onChange({ ...pricing, mode: 'fixed-zones' })} />
            <span><strong>Valor por bairro</strong><small>Uma taxa fixa por região.</small></span>
          </label>
          <label>
            <input type="radio" name="delivery-mode" checked={pricing.mode === 'route'} disabled={!routeConfigured && pricing.mode !== 'route'} onChange={() => onChange({ ...pricing, mode: 'route' })} />
            <span><strong>Distância por rota</strong><small>O frete varia conforme o endereço.</small></span>
          </label>
        </fieldset>
        {!routeConfigured ? <p className="delivery-editor-note">Para ativar o cálculo por rota, configure a chave do Google Maps no servidor.</p> : null}

        <div className="delivery-editor-origin">
          <div><strong><FiMapPin aria-hidden="true" /> Ponto de saída</strong><small>No Google Maps, copie as coordenadas do ponto exato de retirada da loja.</small></div>
          <label>Latitude<input type="number" min="-90" max="90" step="any" value={origin?.latitude ?? ''} placeholder="-9.000000"
            required={pricing.mode === 'route'} onChange={(event) => updateOrigin('latitude', event.target.value)} /></label>
          <label>Longitude<input type="number" min="-180" max="180" step="any" value={origin?.longitude ?? ''} placeholder="-40.000000"
            required={pricing.mode === 'route'} onChange={(event) => updateOrigin('longitude', event.target.value)} /></label>
        </div>

        <div className="delivery-editor-heading">
          <div><h3>Tabela por distância</h3><p>O limite é inclusivo. Acima de {maxKm.toLocaleString('pt-BR')} km, a entrega fica indisponível.</p></div>
          {referenceTiers.length ? <button type="button" onClick={() => onChange({ ...pricing, tiers: referenceTiers })}>Usar tabela de referência</button> : null}
        </div>
        <div className="delivery-editor-tiers">
          <div className="delivery-editor-columns" aria-hidden="true"><span>Início da faixa</span><span>Até (km)</span><span>Frete base (R$)</span><span /></div>
          {tiers.map((tier, index) => (
            <div className="delivery-editor-columns" key={index}>
              <span>{index ? `Acima de ${tiers[index - 1].maxKm.toLocaleString('pt-BR')} km` : '0 km'}</span>
              <input aria-label={`Limite em quilômetros da faixa ${index + 1}`} type="number" min="0.1" max="100" step="0.1" required value={tier.maxKm || ''} onChange={(event) => updateTier(index, { maxKm: Number(event.target.value) })} />
              <input aria-label={`Frete em reais da faixa ${index + 1}`} type="number" min="0" max="1000" step="0.01" required value={tier.fee} onChange={(event) => updateTier(index, { fee: event.target.value === '' ? '' : event.target.valueAsNumber })} />
              <button type="button" aria-label={`Remover faixa ${index + 1}`} disabled={tiers.length === 1} onClick={() => onChange({ ...pricing, tiers: tiers.filter((_, position) => index !== position) })}><FiX aria-hidden="true" /></button>
            </div>
          ))}
        </div>
        <button type="button" className="delivery-editor-add" disabled={tiers.length >= 40 || maxKm >= 100}
          onClick={() => onChange({ ...pricing, tiers: [...tiers, { maxKm: Math.min(100, maxKm + 1), fee: lastTier?.fee ?? 0 }] })}><FiPlus aria-hidden="true" /> Adicionar faixa</button>

        <div className="delivery-editor-simulator">
          <label>Simular distância (km)<input type="text" inputMode="decimal" value={simulatedKm} onChange={(event) => setSimulatedKm(event.target.value)} /></label>
          <output>{simulatedFee !== null
            ? `Frete no checkout: ${formatCurrency(simulatedFee)}`
            : matchingTier ? 'Informe o preço da faixa' : 'Sem faixa para essa distância'}</output>
        </div>

        {routeConfigured ? <details className="delivery-editor-preview">
          <summary>Testar com um endereço em Petrolina</summary>
          <p>O teste usa o ponto de saída e as faixas desta tela, mesmo antes de salvar.</p>
          <div>
            <label>Rua<input value={customerAddress.address} onChange={(event) => setCustomerAddress({ ...customerAddress, address: event.target.value })} /></label>
            <label>Número<input value={customerAddress.number} onChange={(event) => setCustomerAddress({ ...customerAddress, number: event.target.value })} /></label>
            <label>Bairro<input value={customerAddress.neighborhood} onChange={(event) => setCustomerAddress({ ...customerAddress, neighborhood: event.target.value })} /></label>
          </div>
          <button type="button" onClick={testRoute}
            disabled={loading || !origin || origin.latitude === '' || origin.longitude === '' || !Object.values(customerAddress).every((value) => value.trim())}>
            {loading ? 'Calculando…' : 'Testar rota'}
          </button>
          <p role="status">{result?.available && result.distanceKm !== undefined && result.deliveryFee !== undefined
            ? `${result.distanceKm.toLocaleString('pt-BR', { maximumFractionDigits: 3 })} km por vias · ${formatCurrency(result.deliveryFee)}`
            : result?.message}</p>
        </details> : null}
      </div>
    </section>
  )
}
