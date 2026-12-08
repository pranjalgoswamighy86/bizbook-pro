export const FREE_TIER_VALIDITY_DAYS = 30
const SECONDS_PER_HOUR = 3600
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000

/**
 * Registration-number allocation is global across all registered User rows.
 * The caller must serialize the count-and-create operation.
 */
export function getFreeTierHours(registrationNumber: number): number {
  if (!Number.isSafeInteger(registrationNumber) || registrationNumber < 1) {
    throw new RangeError('registrationNumber must be a positive safe integer')
  }
  if (registrationNumber <= 500) return 100
  if (registrationNumber <= 10000) return 50
  return 20
}

export function createFreeTierGrant(registrationNumber: number, grantedAt: Date = new Date()) {
  if (!(grantedAt instanceof Date) || !Number.isFinite(grantedAt.getTime())) {
    throw new TypeError('grantedAt must be a valid Date')
  }
  const hours = getFreeTierHours(registrationNumber)
  const startDate = new Date(grantedAt.getTime())
  const endDate = new Date(startDate.getTime() + FREE_TIER_VALIDITY_DAYS * MILLISECONDS_PER_DAY)
  return {
    hours,
    planName: `${hours}Hrs Free Plan (30 Days)`,
    totalSeconds: hours * SECONDS_PER_HOUR,
    startDate,
    endDate,
  }
}

/**
 * Paid balances are not subject to the free-tier expiry rule.
 * Legacy free balances without an endDate remain unchanged for compatibility;
 * all newly created free grants receive an explicit 30-day endDate.
 */
export function isSubscriptionUsable(
  subscription: { isFreeTier: boolean; endDate: Date | null },
  now: Date = new Date(),
): boolean {
  if (!subscription.isFreeTier || !subscription.endDate) return true
  return subscription.endDate.getTime() > now.getTime()
}
