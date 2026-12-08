import nodemailer from 'nodemailer'

export type FulfillmentProduct = {
  id: string
  name: string
  printifyId: string
  variants?: Array<{ id: string; title: string }>
}

export type ProductLookup = (id: string) => FulfillmentProduct | undefined

type CheckoutSession = {
  id?: string
  payment_status?: string
  customer_email?: string | null
  customer_details?: {
    email?: string | null
    name?: string | null
    phone?: string | null
  } | null
  shipping_details?: {
    name?: string | null
    address?: {
      line1?: string | null
      line2?: string | null
      city?: string | null
      state?: string | null
      postal_code?: string | null
      country?: string | null
    } | null
  } | null
  metadata?: { items?: string | null } | null
}

type CheckoutItem = { p?: string; v?: string; q?: number; productId?: string; variantId?: string; qty?: number }

type ResolvedItem = {
  productId: string
  printifyProductId: string
  variantId: string
  printifyVariantId: number
  quantity: number
  productName: string
  variantTitle: string
}

export type PrintifyOrderPayload = {
  external_id: string
  line_items: Array<{
    product_id: string
    variant_id: number
    quantity: number
    external_id: string
  }>
  shipping_method: 1
  send_shipping_notification: false
  address_to: {
    first_name: string
    last_name: string
    email: string
    phone: string
    country: string
    region: string
    address1: string
    address2: string
    city: string
    zip: string
  }
}

function resolveCheckoutItems(session: CheckoutSession, lookupProduct: ProductLookup): ResolvedItem[] {
  if (!session.id) throw new Error('Checkout Session ID is missing')
  if (session.payment_status !== 'paid') throw new Error(`Checkout Session ${session.id} is not paid`)

  let items: unknown
  try {
    items = JSON.parse(session.metadata?.items || '[]')
  } catch {
    throw new Error(`Checkout Session ${session.id} contains invalid item metadata`)
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error(`Checkout Session ${session.id} contains no items`)
  }

  return items.map((raw, index) => {
    if (!raw || typeof raw !== 'object') throw new Error(`Checkout item ${index + 1} is invalid`)
    const item = raw as CheckoutItem
    const productId = item.productId ?? item.p
    const variantId = item.variantId ?? item.v
    const quantity = item.qty ?? item.q
    if (!productId || !variantId) throw new Error(`Checkout item ${index + 1} is missing its exact product variant`)
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
      throw new Error(`Checkout item ${index + 1} has an invalid quantity`)
    }

    const product = lookupProduct(productId)
    if (!product) throw new Error(`Checkout item ${index + 1} references an unknown product`)
    const variant = product.variants?.find(option => option.id === variantId)
    if (!variant) throw new Error(`Checkout item ${index + 1} has an invalid variant`)
    const numericVariantId = Number(variant.id)
    if (!Number.isSafeInteger(numericVariantId) || numericVariantId <= 0) {
      throw new Error(`Checkout item ${index + 1} has an invalid Printify variant ID`)
    }

    if (!variant.title?.trim()) throw new Error(`Checkout item ${index + 1} has an unsupported variant`)

    return {
      productId,
      printifyProductId: product.printifyId,
      variantId,
      printifyVariantId: numericVariantId,
      quantity,
      productName: product.name,
      variantTitle: variant.title,
    }
  })
}

function customerEmail(session: CheckoutSession): string {
  const email = session.customer_details?.email ?? session.customer_email
  if (!email || !email.includes('@')) throw new Error('Checkout Session has no valid customer email')
  return email
}

function customerName(session: CheckoutSession): string {
  const name = session.shipping_details?.name ?? session.customer_details?.name
  if (!name?.trim()) throw new Error('Checkout Session has no shipping recipient name')
  return name.trim()
}

export function buildPrintifyOrderPayload(session: CheckoutSession, lookupProduct: ProductLookup): PrintifyOrderPayload {
  const items = resolveCheckoutItems(session, lookupProduct)
  const shipping = session.shipping_details?.address
  if (!shipping?.line1 || !shipping.city || !shipping.postal_code || !shipping.country) {
    throw new Error(`Checkout Session ${session.id} has incomplete shipping address`)
  }
  const nameParts = customerName(session).split(/\s+/)
  const firstName = nameParts.shift() || ''
  const lastName = nameParts.join(' ')

  return {
    external_id: session.id!,
    line_items: items.map((item, index) => ({
      product_id: item.printifyProductId,
      variant_id: item.printifyVariantId,
      quantity: item.quantity,
      external_id: `${session.id}:${index + 1}`,
    })),
    shipping_method: 1,
    send_shipping_notification: false,
    address_to: {
      first_name: firstName,
      last_name: lastName,
      email: customerEmail(session),
      phone: session.customer_details?.phone ?? '',
      country: shipping.country,
      region: shipping.state ?? '',
      address1: shipping.line1,
      address2: shipping.line2 ?? '',
      city: shipping.city,
      zip: shipping.postal_code,
    },
  }
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] || character)

export function buildOrderConfirmationEmail(session: CheckoutSession, lookupProduct: ProductLookup) {
  const items = resolveCheckoutItems(session, lookupProduct)
  const to = customerEmail(session)
  const name = customerName(session)
  const reference = session.id!.slice(-8).toUpperCase()
  const orderRows = items.map(item => `${item.productName} — ${item.variantTitle} × ${item.quantity}`)
  const text = [
    `Hi ${name},`,
    '',
    'Thanks for your Dingersville order. We received your payment and order details.',
    '',
    ...orderRows,
    '',
    `Order reference: DING-${reference}`,
    'Questions? Contact support@dingersville.com.',
  ].join('\n')
  const htmlRows = items.map(item =>
    `<li>${escapeHtml(item.productName)} — ${escapeHtml(item.variantTitle)} &times; ${item.quantity}</li>`,
  ).join('')
  const html = `<div style="font-family:Arial,sans-serif;color:#273238;max-width:600px;margin:0 auto;padding:24px"><h1 style="color:#4c286f">Dingersville order received</h1><p>Hi ${escapeHtml(name)},</p><p>Thanks for your order. We received your payment and order details.</p><ul>${htmlRows}</ul><p>Order reference: <strong>DING-${reference}</strong></p><p>Questions? Email <a href="mailto:support@dingersville.com">support@dingersville.com</a>.</p></div>`

  return {
    to,
    subject: `Dingersville order received — DING-${reference}`,
    text,
    html,
  }
}

export async function fulfillCheckoutSession(
  session: CheckoutSession,
  dependencies: {
    lookupProduct: ProductLookup
    createOrder: (payload: PrintifyOrderPayload) => Promise<{ orderId: string; created: boolean }>
    sendEmail: (message: ReturnType<typeof buildOrderConfirmationEmail>) => Promise<void>
  },
): Promise<{ orderId: string; created: boolean }> {
  const payload = buildPrintifyOrderPayload(session, dependencies.lookupProduct)
  const message = buildOrderConfirmationEmail(session, dependencies.lookupProduct)
  const order = await dependencies.createOrder(payload)
  await dependencies.sendEmail(message)
  return order
}

export function assertManualPrintifyApprovalMode(value: string | undefined): void {
  if (value !== 'manual') {
    throw new Error('Printify order approval must be Manual before fulfillment is enabled')
  }
}

export async function createPrintifyOrder(
  payload: PrintifyOrderPayload,
  options: { token: string; shopId: string; fetcher?: typeof fetch },
): Promise<{ orderId: string; created: boolean }> {
  if (!options.token || !options.shopId) throw new Error('Printify API credentials are not configured')
  const response = await (options.fetcher ?? fetch)(
    `https://api.printify.com/v1/shops/${encodeURIComponent(options.shopId)}/orders.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'Dingersville/1.0',
      },
      body: JSON.stringify(payload),
    },
  )

  let result: { id?: string; order?: { id?: string } } = {}
  try {
    result = await response.json() as typeof result
  } catch {
    // A non-JSON provider error is handled below without exposing its body.
  }

  if (response.status === 409) {
    const orderId = result.order?.id
    if (!orderId) throw new Error('Printify reported a duplicate order without an order ID')
    return { orderId, created: false }
  }
  if (!response.ok) throw new Error(`Printify order creation failed with HTTP ${response.status}`)
  if (!result.id) throw new Error('Printify order creation returned no order ID')
  return { orderId: result.id, created: true }
}

export async function sendOrderConfirmationEmail(message: ReturnType<typeof buildOrderConfirmationEmail>) {
  const password = process.env.NEO_SMTP_PASSWORD
  if (!password) throw new Error('Order confirmation email is not configured: NEO_SMTP_PASSWORD is missing')
  const from = process.env.NEO_SMTP_USER || 'support@dingersville.com'
  const host = process.env.NEO_SMTP_HOST || 'smtp0001.neo.space'
  const port = Number(process.env.NEO_SMTP_PORT || 587)
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user: from, pass: password },
  })
  await transporter.sendMail({
    from: `Dingersville <${from}>`,
    to: message.to,
    subject: message.subject,
    text: message.text,
    html: message.html,
  })
}
