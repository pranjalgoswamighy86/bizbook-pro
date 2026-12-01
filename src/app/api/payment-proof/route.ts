import { NextResponse } from 'next/server'

/** Screenshot/UTR payment proof is retired. All purchases use Razorpay. */
export async function POST() {
  return NextResponse.json(
    { error: 'Payment screenshots and manual proof submissions are no longer accepted. Use Razorpay checkout.' },
    { status: 410 }
  )
}

export async function GET() {
  return NextResponse.json(
    { error: 'Payment proof downloads are retired. Payment status is verified directly with Razorpay.' },
    { status: 410 }
  )
}
