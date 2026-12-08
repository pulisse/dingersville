import test from 'node:test'
import assert from 'node:assert/strict'
import { shouldFulfillCheckout } from '../src/lib/stripe-webhook-guards.ts'

const eligiblePayment = {
  livemode: true,
  checkoutPaymentStatus: 'paid',
  paymentIntentStatus: 'succeeded',
  amountRefunded: 0,
}

test('allows a live, paid, succeeded and unrefunded checkout', () => {
  assert.equal(shouldFulfillCheckout(eligiblePayment), true)
})

test('ignores paid test-mode events before any provider order is created', () => {
  assert.equal(shouldFulfillCheckout({ ...eligiblePayment, livemode: false }), false)
})

test('ignores a refunded checkout, including a partial refund', () => {
  assert.equal(shouldFulfillCheckout({ ...eligiblePayment, amountRefunded: 1 }), false)
})

test('requires both the Checkout Session and PaymentIntent to be succeeded', () => {
  assert.equal(shouldFulfillCheckout({ ...eligiblePayment, checkoutPaymentStatus: 'unpaid' }), false)
  assert.equal(shouldFulfillCheckout({ ...eligiblePayment, paymentIntentStatus: 'processing' }), false)
})
