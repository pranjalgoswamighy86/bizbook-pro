import { NextResponse } from 'next/server'

/** Legacy bank-email matching must never grant paid entitlements. */
export async function GET() {
  return NextResponse.json(
    { status: 'disabled', message: 'Legacy bank-email payment matching is retired. Razorpay is the only payment processor.' },
    { status: 410 }
  )
}
