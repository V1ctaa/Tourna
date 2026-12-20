import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { api, ApiFail } from '@/lib/api';
import { SESSION_COOKIE } from '@/lib/config';
import { clientIp, redirectTo } from '@/lib/http';
export async function GET(req: NextRequest) {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return redirectTo(req, '/login?next=%2Fsettings%2Fprivacy');
  try {
    const data = await api('/api/v1/users/me/export', { token, ip: clientIp(req) });
    return new NextResponse(JSON.stringify(data, null, 2), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'content-disposition': 'attachment; filename="global-arena-my-data.json"', 'cache-control': 'no-store' } });
  } catch (e) { return e instanceof ApiFail && e.status === 401 ? redirectTo(req, '/api/session/expired') : redirectTo(req, '/settings/privacy?e=unknown'); }
}
