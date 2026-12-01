import { NextResponse } from 'next/server'

/** Legacy SMS amount matching must never grant paid entitlements. */
export async function GET() {
  return NextResponse.json(
    { status: 'disabled', message: 'Legacy SMS payment matching is retired. Razorpay is the only payment processor.' },
    { status: 410 }
  )
}

export async function POST() {
  return NextResponse.json(
    { status: 'disabled', message: 'Legacy SMS payment matching is retired. Razorpay is the only payment processor.' },
    { status: 410 }
  )
}
