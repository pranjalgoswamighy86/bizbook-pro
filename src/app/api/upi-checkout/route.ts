import { NextResponse } from 'next/server'

/** Legacy UPI checkout is retired; paid entitlements are Razorpay-only. */
export async function POST() {
  return NextResponse.json(
    { error: 'UPI/manual checkout is no longer supported. Please use Razorpay checkout.' },
    { status: 410 }
  )
}
