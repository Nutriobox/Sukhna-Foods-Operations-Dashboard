import { NextResponse } from 'next/server';
import type { NextFetchEvent, NextRequest } from 'next/server';
import { INVOICE_PAGE, invoiceRoute, isInvoiceHost, isInvoicePath } from '@/lib/invoice-host';
import { isToolsProtectedPath, readToolsCookie, verifyToolsSession } from '@/lib/tools-session';
import { productionGate } from '@/lib/production-edge';

// Marketing-only product viewer host. On this subdomain we serve ONLY the
// self-contained product viewer page and block every dashboard route / API,
// so the marketing team cannot reach the rest of the operations dashboard.
const VIEWER_HOST = 'productviewer.sukhnafoods.com';
const VIEWER_FILE = '/product-viewer/index.html';

// Lab-only host for the lab team. It serves ONLY the Lab register, the one API
// that page reads and the logo; every other dashboard page / API is a 404.
// The Lab page keeps its own sign-in (Sukhna Ops username with Lab access).
const LAB_HOST = 'lab.sukhnafoods.com';
const LAB_FILE = '/lab/index.html';
const LAB_ALLOWED = new Set([LAB_FILE, '/api/lab-arrivals', '/logo.png']);

function labOnly(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (LAB_ALLOWED.has(path)) return NextResponse.next();
  if (path === '/' || path === '/lab' || path === '/lab/') {
    const url = req.nextUrl.clone();
    url.pathname = LAB_FILE;
    return NextResponse.rewrite(url);
  }
  return new NextResponse('Not found', { status: 404 });
}

export async function middleware(req: NextRequest, event: NextFetchEvent) {
  const host = (req.headers.get('host') || '').toLowerCase().split(':')[0];

  if (host === LAB_HOST) return labOnly(req);

  // Sukhna Purchase Invoice: its own address serves only that tool (it is shared outside the office).
  if (isInvoiceHost(host)) {
    const to = invoiceRoute(req.nextUrl.pathname);
    if (to === 'pass') return NextResponse.next();
    if (to === 'block') return new NextResponse('Not found', { status: 404 });
    const url = req.nextUrl.clone();
    url.pathname = INVOICE_PAGE;
    return NextResponse.rewrite(url);
  }

  // Any other host (the main opsdashboard) gets the tools sign-in gate below.
  if (host !== VIEWER_HOST) {
    const path = req.nextUrl.pathname;
    if (isInvoicePath(path)) return new NextResponse('Not found', { status: 404 });

    // Sukhna Production Tracking only (/wip and its own APIs): screen pass or email sign-in. With
    // PRODUCTION_AUTH_MODE unset this answers null at once and everything below runs exactly as before.
    const gate = await productionGate(req, event);
    if (gate) return gate;

    if (!isToolsProtectedPath(path)) return NextResponse.next();

    // Factory Costing and Salary Structure need a signed-in session.
    const session = await verifyToolsSession(readToolsCookie(req.headers.get('cookie')));
    if (session) return NextResponse.next();

    if (path.startsWith('/api/')) {
      return NextResponse.json({ ok: false, error: 'Sign in to use this tool.' }, { status: 401 });
    }
    const login = req.nextUrl.clone();
    login.pathname = '/tools-login';
    login.search = `?next=${encodeURIComponent(path + req.nextUrl.search)}`;
    return NextResponse.redirect(login);
  }

  const path = req.nextUrl.pathname;

  // Allow the product viewer file itself (it is fully self-contained).
  if (path === VIEWER_FILE || path === '/product-viewer' || path === '/product-viewer/') {
    if (path !== VIEWER_FILE) {
      const url = req.nextUrl.clone();
      url.pathname = VIEWER_FILE;
      return NextResponse.rewrite(url);
    }
    return NextResponse.next();
  }

  // Root of the subdomain -> show the product viewer.
  if (path === '/') {
    const url = req.nextUrl.clone();
    url.pathname = VIEWER_FILE;
    return NextResponse.rewrite(url);
  }

  // Everything else on this subdomain (dashboard pages, /api, etc.) is blocked.
  return new NextResponse('Not found', { status: 404 });
}

export const config = {
  // Run on all routes except Next's internal static assets.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
