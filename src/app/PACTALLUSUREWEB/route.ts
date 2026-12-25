// PACT's own address is /PACTALLUSUREWEB/ and it goes back there by itself when its session ends or someone signs out.
// The dashboard answered that address with "404 page not found", so the hidden PACT stayed dead until the run timed
// out (seen live 2026-12-25). It now leads to PACT's start page; the browser keeps the #/... part, PACT shows its login
// and the saved login is pressed as usual.
export const dynamic = "force-dynamic";
export function GET() {
  return new Response(null, { status: 307, headers: { location: "/PACTALLUSUREWEB/index.html", "cache-control": "no-store" } });
}
