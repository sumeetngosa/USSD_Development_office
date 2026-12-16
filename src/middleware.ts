import { clerkMiddleware } from '@clerk/nextjs/server';

/**
 * Admin routes are the only Clerk-protected area; subscribers never sign in.
 * The admin UI itself is out of scope (project.md §12) — this wires protection
 * only, so `/admin/*` requires an authenticated Clerk session.
 */
export default clerkMiddleware(async (auth, request) => {
  if (request.nextUrl.pathname.startsWith('/admin')) {
    await auth.protect();
  }
});

export const config = {
  // Only /admin/* needs Clerk. Keeping the matcher narrow means /api/* —
  // including the gateway's /api/ussd/callback — never runs Clerk middleware
  // or pays its latency inside the 8s function budget.
  matcher: ['/admin(.*)'],
};
