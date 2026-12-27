/**
 * Helpers for the shared subscription wallet used by a user's owned companies.
 * Older/migrated accounts may have a subscription row on more than one company.
 */
export interface SubscriptionWalletBalance {
  id: string
  remainingSeconds: number
}
export interface WalletUsageAllocation {
  id: string
  secondsToDeduct: number
  remainingAfter: number
}
function walletSeconds(value: number): number {
  const seconds = Number(value)
  if (!Number.isFinite(seconds) || seconds <= 0) return 0
  const wholeSeconds = Math.trunc(seconds)
  if (!Number.isSafeInteger(wholeSeconds)) throw new RangeError('Wallet balance exceeds safe integer precision')
  return wholeSeconds
}

export function sumWalletRemainingSeconds(subscriptions: Array<Pick<SubscriptionWalletBalance, 'remainingSeconds'>>): number {
  return subscriptions.reduce((total, subscription) => {
    const combined = total + walletSeconds(subscription.remainingSeconds)
    if (!Number.isSafeInteger(combined)) throw new RangeError('Combined wallet balance exceeds safe integer precision')
    return combined
  }, 0)
}
export function allocateWalletUsage(subscriptions: SubscriptionWalletBalance[], secondsUsed: number): WalletUsageAllocation[] {
  if (!Number.isSafeInteger(secondsUsed) || secondsUsed <= 0) throw new RangeError('secondsUsed must be a positive safe whole number')
  const ids = new Set<string>()
  for (const subscription of subscriptions) {
    if (!subscription.id || ids.has(subscription.id)) throw new RangeError('Wallet subscription IDs must be unique and nonempty')
    ids.add(subscription.id)
  }
  let secondsLeft = secondsUsed
  const allocations: WalletUsageAllocation[] = []
  for (const subscription of subscriptions) {
    if (secondsLeft <= 0) break
    const available = walletSeconds(subscription.remainingSeconds)
    const secondsToDeduct = Math.min(available, secondsLeft)
    if (secondsToDeduct <= 0) continue
    allocations.push({ id: subscription.id, secondsToDeduct, remainingAfter: available - secondsToDeduct })
    secondsLeft -= secondsToDeduct
  }
  return allocations
}
