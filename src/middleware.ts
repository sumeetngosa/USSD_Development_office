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
  matcher: [
    // Skip Next.js internals and static files unless they are found in search params.
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    // Always run for API routes.
    '/(api|trpc)(.*)',
  ],
};
