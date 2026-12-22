import { NextResponse } from 'next/server';
import { readSession } from '../../../lib/sessionCookie';
import { getConsumption, isConfigured } from '../../../lib/eloverblik';

export const dynamic = 'force-dynamic';

const refuse = (status, error) => NextResponse.json({ error }, { status });

// Electricity use per meter. The meters belong to the server's Eloverblik account, not to the
// session, and any Athom account can sign in to the dashboard. So only users of the one Homey
// named in ENERGINET_HOMEY_ID see them; without it nobody does.
// ?quick=1 answers with what the server has, without waiting for anything newer.
export async function GET(request) {
  const session = await readSession();
  if (!session) return refuse(401, 'Du er logget af. Log ind på Homey igen');

  const homeyId = (process.env.ENERGINET_HOMEY_ID || '').trim();
  if (!homeyId) return refuse(503, `Sæt ENERGINET_HOMEY_ID på serveren. Denne Homey har id ${session.homeyId}`);
  if (session.homeyId !== homeyId) return refuse(403, `Elforbruget hører til en anden Homey. Denne har id ${session.homeyId}`);
  if (!isConfigured()) return refuse(503, 'Sæt ENERGINET_API på serveren til din token fra eloverblik.dk');

  try {
    return NextResponse.json(await getConsumption({ quick: new URL(request.url).searchParams.get('quick') === '1' }));
  } catch (e) {
    return refuse(502, String(e.message || e));
  }
}
