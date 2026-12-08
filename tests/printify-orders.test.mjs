import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPrintifyOrderPayload, buildOrderConfirmationEmail, createPrintifyOrder, fulfillCheckoutSession, assertManualPrintifyApprovalMode } from '../src/lib/printify-orders.ts'

const paidSession = {
  id: 'cs_test_dingersville_123',
  payment_status: 'paid',
  customer_details: {
    email: 'customer@example.com',
    name: 'Casey Customer',
    phone: '555-0100',
  },
  shipping_details: {
    name: 'Casey Customer',
    address: {
      line1: '123 Fairway Ave',
      line2: 'Unit 4',
      city: 'Detroit',
      state: 'MI',
      postal_code: '48201',
      country: 'US',
    },
  },
  metadata: {
    items: JSON.stringify([{ p: 'hat-001', v: '118705', q: 2 }]),
  },
}

const cap = {
  id: 'hat-001',
  name: 'Dinger Cap',
  printifyId: '68ce1e546d18a047f20632be',
  variants: [{ id: '118705', title: 'Dark Navy / L/XL' }],
}
const findProduct = (id) => id === cap.id ? cap : undefined

test('maps a paid selection to the exact existing Printify product and variant', () => {
  assert.deepEqual(buildPrintifyOrderPayload(paidSession, findProduct), {
    external_id: 'cs_test_dingersville_123',
    line_items: [{
      product_id: '68ce1e546d18a047f20632be',
      variant_id: 118705,
      quantity: 2,
      external_id: 'cs_test_dingersville_123:1',
    }],
    shipping_method: 1,
    send_shipping_notification: false,
    address_to: {
      first_name: 'Casey',
      last_name: 'Customer',
      email: 'customer@example.com',
      phone: '555-0100',
      country: 'US',
      region: 'MI',
      address1: '123 Fairway Ave',
      address2: 'Unit 4',
      city: 'Detroit',
      zip: '48201',
    },
  })
})

test('does not create a Printify order for an unpaid Checkout Session', () => {
  assert.throws(
    () => buildPrintifyOrderPayload({ ...paidSession, payment_status: 'unpaid' }, findProduct),
    /not paid/,
  )
})

test('rejects an unknown or mismatched Printify variant instead of using the default', () => {
  const invalid = {
    ...paidSession,
    metadata: { items: JSON.stringify([{ p: 'hat-001', v: 'not-a-variant', q: 1 }]) },
  }
  assert.throws(() => buildPrintifyOrderPayload(invalid, findProduct), /invalid variant/)
})

test('escapes customer-provided content in the confirmation email', () => {
  const session = {
    ...paidSession,
    shipping_details: {
      ...paidSession.shipping_details,
      name: '<script>alert(1)</script> Casey',
    },
  }
  const email = buildOrderConfirmationEmail(session, findProduct)
  assert.equal(email.to, 'customer@example.com')
  assert.match(email.subject, /Dingersville order received/)
  assert.match(email.html, /&lt;script&gt;/)
  assert.doesNotMatch(email.html, /<script>/)
  assert.match(email.text, /Dark Navy/)
})

test('submits the order with a stable session external ID and bearer authentication', async () => {
  const payload = buildPrintifyOrderPayload(paidSession, findProduct)
  let request
  const result = await createPrintifyOrder(payload, {
    token: 'test-printify-token',
    shopId: 'test-shop-42',
    fetcher: async (url, init) => {
      request = { url, init }
      return new Response(JSON.stringify({ id: 'printify-order-123' }), { status: 201 })
    },
  })

  assert.equal(result.orderId, 'printify-order-123')
  assert.equal(result.created, true)
  assert.equal(request.url, 'https://api.printify.com/v1/shops/test-shop-42/orders.json')
  assert.equal(request.init.headers.Authorization, 'Bearer test-printify-token')
  assert.equal(JSON.parse(request.init.body).external_id, paidSession.id)
})

test('treats Printify duplicate-external-ID response as an existing order, not a retryable duplicate', async () => {
  const payload = buildPrintifyOrderPayload(paidSession, findProduct)
  const result = await createPrintifyOrder(payload, {
    token: 'test-printify-token',
    shopId: 'test-shop-42',
    fetcher: async () => new Response(JSON.stringify({ order: { id: 'printify-order-existing' } }), { status: 409 }),
  })

  assert.deepEqual(result, { orderId: 'printify-order-existing', created: false })
})

test('retry after email failure reuses the Printify order ID and retries confirmation', async () => {
  let printifyCreates = 0
  let emailAttempts = 0
  const createOrder = async () => {
    printifyCreates += 1
    return printifyCreates === 1
      ? { orderId: 'printify-order-123', created: true }
      : { orderId: 'printify-order-123', created: false }
  }
  const sendEmail = async () => {
    emailAttempts += 1
    if (emailAttempts === 1) throw new Error('SMTP unavailable')
  }

  await assert.rejects(
    fulfillCheckoutSession(paidSession, { lookupProduct: findProduct, createOrder, sendEmail }),
    /SMTP unavailable/,
  )
  const result = await fulfillCheckoutSession(paidSession, { lookupProduct: findProduct, createOrder, sendEmail })

  assert.deepEqual(result, { orderId: 'printify-order-123', created: false })
  assert.equal(printifyCreates, 2)
  assert.equal(emailAttempts, 2)
})

test('requires Printify order approval to be confirmed manual before fulfilling', () => {
  assert.throws(() => assertManualPrintifyApprovalMode(undefined), /must be Manual/)
  assert.throws(() => assertManualPrintifyApprovalMode('automatic'), /must be Manual/)
  assert.doesNotThrow(() => assertManualPrintifyApprovalMode('manual'))
})
