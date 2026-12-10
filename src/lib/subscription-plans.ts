/**
 * Central pricing source for subscription plans.
 *
 * discountPercent is the percentage discount from MRP.
 * finalPrice is the customer's plan base price before any extra-user
 * surcharge or payment-gateway fees. The Recharge.discountAmount database
 * field historically stores this final base price; preserve that mapping
 * when writing recharge records.
 */
export type SubscriptionPlan = {
  hours: number
  name: string
  mrp: number
  discountPercent: number
  finalPrice: number
  totalSeconds: number
  roleAllocation: {
    MAIN_ADMIN: number
    JUNIOR_ADMIN: number
    DATA_ENTRY: number
    VIEW_ONLY: number
  }
}

export const SUBSCRIPTION_PLANS: readonly SubscriptionPlan[] = [
  {
    hours: 50,
    name: '50Hrs Plan',
    mrp: 749,
    discountPercent: 64,
    finalPrice: 269.64,
    totalSeconds: 180000,
    roleAllocation: { MAIN_ADMIN: 10, JUNIOR_ADMIN: 15, DATA_ENTRY: 25, VIEW_ONLY: 0 },
  },
  {
    hours: 100,
    name: '100Hrs Plan',
    mrp: 1449,
    discountPercent: 68,
    finalPrice: 463.68,
    totalSeconds: 360000,
    roleAllocation: { MAIN_ADMIN: 20, JUNIOR_ADMIN: 30, DATA_ENTRY: 50, VIEW_ONLY: 0 },
  },
  {
    hours: 200,
    name: '200Hrs Plan',
    mrp: 2849,
    discountPercent: 72,
    finalPrice: 797.72,
    totalSeconds: 720000,
    roleAllocation: { MAIN_ADMIN: 40, JUNIOR_ADMIN: 60, DATA_ENTRY: 100, VIEW_ONLY: 0 },
  },
  {
    hours: 500,
    name: '500Hrs Plan',
    mrp: 7049,
    discountPercent: 74.4,
    finalPrice: 1804.54,
    totalSeconds: 1440000,
    roleAllocation: { MAIN_ADMIN: 80, JUNIOR_ADMIN: 120, DATA_ENTRY: 200, VIEW_ONLY: 0 },
  },
  {
    hours: 1000,
    name: '1000Hrs Plan',
    mrp: 14049,
    discountPercent: 76.8,
    finalPrice: 3259.37,
    totalSeconds: 2880000,
    roleAllocation: { MAIN_ADMIN: 40, JUNIOR_ADMIN: 60, DATA_ENTRY: 100, VIEW_ONLY: 0 },
  },
]

export const SUBSCRIPTION_PLANS_BY_HOURS: Readonly<Record<number, SubscriptionPlan>> =
  Object.freeze(SUBSCRIPTION_PLANS.reduce<Record<number, SubscriptionPlan>>((lookup, plan) => {
    lookup[plan.hours] = plan
    return lookup
  }, {}))

export function roundSubscriptionPrice(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100
}

export function calculateSubscriptionSurcharge(finalPrice: number, hasExtraUsers: boolean): number {
  return hasExtraUsers ? roundSubscriptionPrice(finalPrice * 0.15) : 0
}
