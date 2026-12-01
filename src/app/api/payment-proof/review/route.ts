import { NextResponse } from 'next/server'

/** Manual Super Admin payment approval is retired. */
export async function POST() {
  return NextResponse.json(
    { error: 'Manual payment approval is disabled. Razorpay captured payments are credited automatically.' },
    { status: 410 }
  )
}
