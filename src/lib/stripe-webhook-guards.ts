export type CheckoutFulfillmentGuardInput = {
  livemode: boolean
  checkoutPaymentStatus: string
  paymentIntentStatus: string
  amountRefunded: number
}

export function shouldFulfillCheckout(input: CheckoutFulfillmentGuardInput): boolean {
  return input.livemode === true
    && input.checkoutPaymentStatus === 'paid'
    && input.paymentIntentStatus === 'succeeded'
    && Number.isSafeInteger(input.amountRefunded)
    && input.amountRefunded === 0
}
