import { getHeader, type H3Event } from 'h3'
import { serverSupabaseClient } from '#supabase/server'

export async function getUserIdFromToken(event: H3Event): Promise<string | null> {
  const client = await serverSupabaseClient(event)
  const header = getHeader(event, 'authorization')
  if (header?.startsWith('Bearer ')) {
    const { data, error } = await client.auth.getUser(header.slice(7))
    return error ? null : (data.user?.id ?? null)
  }
  // Native <img> requests carry the session cookie. getClaims verifies the token.
  const { data, error } = await client.auth.getClaims()
  return error ? null : (data?.claims.sub ?? null)
}
