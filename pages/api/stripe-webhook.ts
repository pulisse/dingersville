import type { NextApiRequest, NextApiResponse } from 'next'
import Stripe from 'stripe'
import { byId } from '@/lib/products'
import { shouldFulfillCheckout } from '@/lib/stripe-webhook-guards'
import {
  assertManualPrintifyApprovalMode,
  createPrintifyOrder,
  fulfillCheckoutSession,
  sendOrderConfirmationEmail,
} from '@/lib/printify-orders'

const stripeSecretKey = process.env.STRIPE_SECRET_KEY
if (!stripeSecretKey) {
  throw new Error('STRIPE_SECRET_KEY is not set. Configure it in Netlify project settings -> Environment variables.')
}

const stripe = new Stripe(stripeSecretKey, {
  apiVersion: '2024-10-28.acacia',
})

export const config = {
  api: {
    bodyParser: false,
  },
}

async function getRawBody(req: NextApiRequest): Promise<Buffer> {
  if (Buffer.isBuffer(req.body)) return req.body
  if (typeof req.body === 'string') return Buffer.from(req.body)

  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET
  if (!webhookSecret) {
    console.error('STRIPE_WEBHOOK_SECRET is missing')
    return res.status(500).json({ error: 'Webhook is not configured' })
  }

  const signature = req.headers['stripe-signature']
  if (typeof signature !== 'string') {
    return res.status(400).json({ error: 'missing stripe-signature header' })
  }

  let event: Stripe.Event
  try {
    const rawBody = await getRawBody(req)
    event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret)
  } catch (err) {
    console.error('Webhook signature verification failed:', err instanceof Error ? err.message : 'unknown error')
    return res.status(400).json({ error: 'Webhook signature verification failed' })
  }

  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const session = event.data.object as Stripe.Checkout.Session
    if (!event.livemode) {
      return res.status(200).json({ received: true, ignored: 'test-mode event' })
    }
    if (session.payment_status !== 'paid') {
      return res.status(200).json({ received: true, ignored: 'payment not complete' })
    }

    const paymentIntentId = typeof session.payment_intent === 'string'
      ? session.payment_intent
      : session.payment_intent?.id
    if (!paymentIntentId) {
      console.error('Paid Checkout Session has no PaymentIntent to verify')
      return res.status(500).json({ error: 'Payment state could not be verified' })
    }

    try {
      const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] })
      const latestCharge = typeof paymentIntent.latest_charge === 'string'
        ? await stripe.charges.retrieve(paymentIntent.latest_charge)
        : paymentIntent.latest_charge
      if (!latestCharge) throw new Error('PaymentIntent has no latest charge')

      if (!shouldFulfillCheckout({
        livemode: event.livemode,
        checkoutPaymentStatus: session.payment_status,
        paymentIntentStatus: paymentIntent.status,
        amountRefunded: latestCharge.amount_refunded,
      })) {
        return res.status(200).json({ received: true, ignored: 'payment is not settled or was refunded' })
      }
    } catch (err) {
      console.error('Could not verify Checkout Session payment state:', err instanceof Error ? err.message : 'unknown error')
      return res.status(500).json({ error: 'Payment state could not be verified; retry is safe' })
    }

    const token = process.env.PRINTIFY_API_TOKEN
    const shopId = process.env.PRINTIFY_SHOP_ID
    if (!token || !shopId) {
      console.error('Printify fulfillment is not configured')
      return res.status(500).json({ error: 'Fulfillment is not configured' })
    }
    try {
      assertManualPrintifyApprovalMode(process.env.PRINTIFY_ORDER_APPROVAL_MODE)
    } catch (err) {
      console.error(err instanceof Error ? err.message : 'Printify approval mode is not confirmed')
      return res.status(500).json({ error: 'Printify order approval must be set to Manual first' })
    }

    try {
      const result = await fulfillCheckoutSession(session, {
        lookupProduct: id => byId(id),
        createOrder: payload => createPrintifyOrder(payload, { token, shopId }),
        sendEmail: sendOrderConfirmationEmail,
      })
      console.log(`Printify order ${result.orderId} handled for Checkout Session ${session.id}`)
    } catch (err) {
      console.error('Checkout fulfillment failed:', err instanceof Error ? err.message : 'unknown error')
      // Printify external_id is the Stripe Checkout Session ID, so Stripe retries
      // safely resolve to the existing Printify order rather than creating a duplicate.
      return res.status(500).json({ error: 'Fulfillment failed; retry is safe' })
    }
  }

  if (event.type === 'payment_intent.payment_failed') {
    const paymentIntent = event.data.object as Stripe.PaymentIntent
    console.error('Payment failed for intent:', paymentIntent.id)
  }

  return res.status(200).json({ received: true })
}
