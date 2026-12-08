/**
 * connect.js — the page Claude sends you to when Plates is added as a
 * connector: sign in if needed, then Allow or Deny.
 *
 * Supabase Auth runs the sign-in for Claude (an OAuth server); this page is
 * only the question it asks you. Allowing gives Claude a token that is your own
 * Plates sign-in, so it can read and log exactly what you can in the app.
 *
 * The request's id is kept for the round trip through Google, which comes back
 * to this page without it.
 */

const KEY = 'plates-connect-authorization';

/**
 * Where this page is at. Each stage is what to show:
 *   missing   no request to answer
 *   signin    not signed in to Plates on this browser
 *   refused   signed in, but not a Plates member
 *   expired   the request is gone (too old, or already answered)
 *   ask       who is asking, waiting on Allow or Deny
 *   leaving   answered; on the way back to Claude
 */
export async function load({ client, href, storage, membership }) {
  const fromUrl = new URL(href).searchParams.get('authorization_id');
  if (fromUrl) storage.setItem(KEY, fromUrl);
  const id = fromUrl ?? storage.getItem(KEY);
  if (!id) return { stage: 'missing' };

  const { data: { session } } = await client.auth.getSession();
  if (!session) return { stage: 'signin', id };

  const { isMember } = await membership();
  if (!isMember) {
    // Said back to Claude too, so it doesn't wait on an answer.
    await client.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true }).catch(() => {});
    storage.removeItem(KEY);
    return { stage: 'refused', email: session.user?.email ?? '' };
  }

  const { data, error } = await client.auth.oauth.getAuthorizationDetails(id);
  if (error || !data) {
    storage.removeItem(KEY);
    return { stage: 'expired' };
  }
  // Allowed before: Supabase answers at once, with where to send you.
  if (!('authorization_id' in data) && data.redirect_url) {
    storage.removeItem(KEY);
    return { stage: 'leaving', to: data.redirect_url };
  }
  return { stage: 'ask', id, app: data.client?.name || data.client?.client_name || 'An app', email: session.user?.email ?? '' };
}

/** Allow or Deny, then back to the app that asked. */
export async function decide({ client, storage, id, allow }) {
  // The page does the going itself, after the id is cleared.
  const quiet = { skipBrowserRedirect: true };
  const { data, error } = allow
    ? await client.auth.oauth.approveAuthorization(id, quiet)
    : await client.auth.oauth.denyAuthorization(id, quiet);
  storage.removeItem(KEY);
  if (error || !data?.redirect_url) return { stage: 'expired' };
  return { stage: 'leaving', to: data.redirect_url };
}
