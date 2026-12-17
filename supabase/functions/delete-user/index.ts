import { createClient } from 'npm:@supabase/supabase-js@2.112.3'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: object, status = 200) => Response.json(body, { headers: corsHeaders, status })
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405)

  const token = req.headers.get('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1]
  if (!token) return json({ error: 'Sign in to manage team members.' }, 401)

  try {
    const url = Deno.env.get('SUPABASE_URL') ?? ''
    const client = createClient(url, Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
      global: { headers: { Authorization: `Bearer ${token}` } },
    })
    const { data: { user }, error: authError } = await client.auth.getUser(token)
    if (authError || !user) return json({ error: 'Sign in to manage team members.' }, 401)

    const { data: actor, error: actorError } = await client.from('profiles')
      .select('company_id, role, is_active').eq('id', user.id).maybeSingle()
    if (actorError) throw actorError
    if (!actor?.company_id || actor.is_active === false || !['admin', 'owner'].includes(actor.role)) {
      return json({ error: 'Only a company administrator can delete team members.' }, 403)
    }

    const payload = await req.json().catch(() => null)
    const userId = payload?.userId
    if (typeof userId !== 'string' || !uuid.test(userId)) {
      return json({ error: 'A valid team member ID is required.' }, 400)
    }
    if (userId.toLowerCase() === user.id.toLowerCase()) {
      return json({ error: 'You cannot delete your own account from Team Management.' }, 409)
    }

    const { data: target, error: targetError } = await client.from('profiles')
      .select('id, role, removed_from_team_at').eq('id', userId).eq('company_id', actor.company_id).maybeSingle()
    if (targetError) throw targetError
    if (!target) return json({ error: 'Team member not found in your company.' }, 404)
    if (target.role === 'owner') return json({ error: 'The company owner cannot be deleted.' }, 409)
    if (target.removed_from_team_at) return json({ success: true, historyPreserved: true })

    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '')
    const { error: deleteError } = await admin.auth.admin.deleteUser(target.id)
    if (!deleteError) return json({ success: true })
    if (deleteError.status !== 500 || deleteError.message !== 'Database error deleting user') throw deleteError

    // Auth returns this database error when history prevents the profile cascade.
    // Its archival deletion keeps the profile ID while permanently removing sign-in.
    const { error: archiveError } = await admin.auth.admin.deleteUser(target.id, true)
    if (archiveError) throw archiveError
    const { data: archived, error: archiveProfileError } = await client.from('profiles')
      .select('removed_from_team_at').eq('id', target.id).eq('company_id', actor.company_id).maybeSingle()
    if (archiveProfileError) throw archiveProfileError
    if (!archived?.removed_from_team_at) throw new Error('The removed team member profile was not archived.')
    return json({ success: true, historyPreserved: true })
  } catch (error) {
    console.error('Team member deletion failed', error)
    return json({
      error: 'Could not remove this team member. To revoke workspace access now, edit their profile and turn off Active Account.',
    }, 500)
  }
})
