import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import request from 'supertest'

import { createApp } from '../app.js'
import { findDeliveryTier, referenceDeliveryTiers } from '../config/deliveryPricing.js'

test('aplica a tabela da imagem sem lacunas nas viradas de faixa', () => {
  const fee = (meters) => findDeliveryTier(referenceDeliveryTiers, meters)?.fee
  assert.equal(fee(0), 6)
  assert.equal(fee(1000), 6)
  assert.equal(fee(1001), 7)
  assert.equal(fee(9000), 14)
  assert.equal(fee(9001), 15)
  assert.equal(fee(9900), 15)
  assert.equal(fee(9901), 16)
  assert.equal(fee(10000), 16)
  assert.equal(fee(10001), 17)
  assert.equal(fee(13001), 23.5)
  assert.equal(fee(14000), 23.5)
  assert.equal(fee(14001), undefined)
})

test('gestor simula a rota e o checkout cobra somente a cotação vigente do endereço', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'encanto-frete-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  process.env.DATABASE_URL = ''
  process.env.STORE_FORCE_OPEN = 'true'
  process.env.ADMIN_PASSWORD = 'senha-do-ambiente-de-teste'
  process.env.SESSION_SECRET = 'segredo-de-sessao-com-mais-de-24-caracteres'
  delete process.env.GOOGLE_MAPS_SERVER_KEY
  for (const type of ['STORE_SETTINGS', 'ORDERS', 'USERS', 'ADDRESSES', 'LOYALTY']) {
    process.env[`${type}_FILE`] = path.join(directory, `${type}.json`)
  }

  const app = createApp()
  const manager = request.agent(app)
  await manager.post('/api/admin/login').send({ password: process.env.ADMIN_PASSWORD }).expect(200)
  const admin = await manager.get('/api/admin/store-settings').expect(200)
  const pricing = {
    mode: 'route',
    origin: { latitude: -9.4, longitude: -40.5 },
    tiers: admin.body.referenceDeliveryTiers,
  }
  const settings = { ...admin.body.settings, deliveryPricing: pricing }
  await manager.put('/api/admin/store-settings').send(settings).expect(400)
  process.env.GOOGLE_MAPS_SERVER_KEY = 'maps-mock-key'
  await manager.put('/api/admin/store-settings').send({
    ...settings,
    deliveryPricing: { ...pricing, tiers: [{ maxKm: 2, fee: 8 }, { maxKm: 1, fee: 6 }] },
  }).expect(400)
  await manager.put('/api/admin/store-settings').send(settings).expect(200)

  let meters = 9901
  let partial = false
  let routeRequests = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const provider = new URL(url)
    if (provider.hostname === 'maps.googleapis.com') {
      assert.equal(provider.searchParams.get('address'), 'Rua de Teste, 100, Centro, Petrolina - PE')
      return Response.json({
        status: 'OK',
        results: [{
          place_id: 'endereco-teste',
          partial_match: partial,
          geometry: { location_type: 'ROOFTOP' },
          address_components: [
            { types: ['street_number'], long_name: '100' },
            { types: ['administrative_area_level_2'], long_name: 'Petrolina' },
            { types: ['administrative_area_level_1'], short_name: 'PE' },
            { types: ['country'], short_name: 'BR' },
          ],
        }],
      })
    }
    assert.equal(provider.hostname, 'routes.googleapis.com')
    const body = JSON.parse(options.body)
    assert.deepEqual(body.origin.location.latLng, pricing.origin)
    assert.equal(body.destination.placeId, 'endereco-teste')
    assert.equal(body.travelMode, 'TWO_WHEELER')
    routeRequests += 1
    return Response.json({ routes: [{ distanceMeters: meters }] })
  })
  const address = { address: 'Rua de Teste', number: '100', neighborhood: 'Centro' }
  await request(app).post('/api/admin/delivery-preview').send({ pricing, customerAddress: address }).expect(401)
  const preview = await manager.post('/api/admin/delivery-preview').send({ pricing, customerAddress: address }).expect(200)
  assert.equal(preview.body.deliveryFee, 16.24)
  assert.equal(preview.body.quoteToken, undefined)
  const zones = await request(app).get('/api/delivery-zones').expect(200)
  assert.equal(zones.body.calculationMode, 'route')
  assert.deepEqual(zones.body.zones, [])
  const quote = await request(app).post('/api/calculate-delivery').send(address).expect(200)
  assert.equal(quote.body.distanceKm, 9.901)
  assert.equal(quote.body.tierMaxKm, 10)
  assert.equal(quote.body.deliveryFee, 16.24)

  const customer = request.agent(app)
  const productId = 'bolo-de-pote-kitkat-supreme'
  const order = {
    customer: { ...address, name: 'Cliente de teste', phone: '87999999980' },
    items: [{ id: productId, productId, quantity: 1 }],
    payment_method: 'card-delivery',
    delivery_fee: 0.01,
    total: 0.01,
  }
  const missing = await customer.post('/api/orders').send(order).expect(409)
  assert.equal(missing.body.code, 'DELIVERY_QUOTE_INVALID')
  const orderWithQuote = { ...order, delivery_quote_token: quote.body.quoteToken }
  await customer.post('/api/orders').send({
    ...orderWithQuote,
    customer: { ...order.customer, number: '101' },
  }).expect(409)
  const tampered = quote.body.quoteToken.replace(/^9901/, '1000')
  await customer.post('/api/orders').send({ ...orderWithQuote, delivery_quote_token: tampered }).expect(409)
  const placed = await customer.post('/api/orders').send(orderWithQuote).expect(201)
  const tracking = await customer.get(`/api/orders/${placed.body.order_id}`).expect(200)
  assert.equal(tracking.body.delivery_fee, 16.24)
  assert.equal(tracking.body.total, 31.23)
  assert.equal(tracking.body.distanceKm, 9.901)
  assert.equal(routeRequests, 2)

  const originalNow = Date.now
  const clock = t.mock.method(Date, 'now', () => Math.max(originalNow(), quote.body.expiresAt))
  await customer.post('/api/orders').send(orderWithQuote).expect(409)
  clock.mock.restore()

  const updatedTiers = pricing.tiers.map((tier) => tier.maxKm === 10 ? { ...tier, fee: 16.5 } : tier)
  await manager.put('/api/admin/store-settings').send({
    ...settings, deliveryPricing: { ...pricing, tiers: updatedTiers },
  }).expect(200)
  await customer.post('/api/orders').send(orderWithQuote).expect(409)

  meters = 14001
  const distant = await request(app).post('/api/calculate-delivery').send(address).expect(200)
  assert.equal(distant.body.available, false)
  assert.match(distant.body.message, /14 km/)
  partial = true
  const unresolved = await request(app).post('/api/calculate-delivery').send(address).expect(200)
  assert.equal(unresolved.body.available, false)
  assert.equal(routeRequests, 3)
})
