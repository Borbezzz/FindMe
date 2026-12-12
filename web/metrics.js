import { inject } from '@vercel/analytics'

if (process.env.VERCEL_ENV === 'production') {
  // Guest links contain private credentials in the fragment. Report only the public page.
  const beforeSend = event => ({ ...event, url: location.origin + location.pathname })
  inject({ beforeSend })
}
