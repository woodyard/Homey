import { NextResponse } from 'next/server';
import { APP_VERSION } from '../../../lib/version';

// The version the server runs, so an open dashboard can see that it is an old one.
export const dynamic = 'force-dynamic';

export function GET() {
  return NextResponse.json({ version: APP_VERSION }, { headers: { 'Cache-Control': 'no-store' } });
}
