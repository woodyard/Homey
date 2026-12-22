import { NextResponse } from 'next/server';
import { readSession, persistSession } from '../../../../lib/sessionCookie';
import { homeyFetch } from '../../../../lib/homey';
import { CAR_STATUS_VAR } from '../../../../lib/car';

// The car's details (lib/car.js), published by the HomeyScript "bmw-data". Read-only; status is
// null until the script has published once, and the card then shows the device's own values.
export async function GET() {
  const session = await readSession();
  if (!session) return NextResponse.json({ error: 'not_authenticated' }, { status: 401 });
  try {
    const vars = Object.values(await homeyFetch(session, '/api/manager/logic/variable') || {});
    const v = vars.find((x) => x.name === CAR_STATUS_VAR);
    let status = null;
    if (v && v.value) { try { status = JSON.parse(v.value); } catch { status = null; } }
    const res = NextResponse.json({ status });
    persistSession(res, session);
    return res;
  } catch (e) {
    return NextResponse.json({ error: String(e.message || e) }, { status: 502 });
  }
}
