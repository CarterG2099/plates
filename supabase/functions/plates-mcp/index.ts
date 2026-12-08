// plates-mcp — Plates as a Claude connector.
//
// Add it in Claude as a custom connector at
//   https://<ref>.supabase.co/functions/v1/plates-mcp
// Claude signs in through Supabase Auth's OAuth server; the Plates page
// connect.html asks the member to allow it. Each token is that member's own,
// so the database's rules decide every answer, as in the app.
//
// verify_jwt is off: the first request has no token by design (the 401 is
// how Claude learns where to sign in), and the token is checked here instead.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { handle } from "./http.ts";

const BASE = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

Deno.serve((req) =>
  handle(req, {
    resource: `${BASE}/functions/v1/plates-mcp`,
    issuer: `${BASE}/auth/v1`,
    async connect(token) {
      const db = createClient(BASE, KEY, {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: { persistSession: false, autoRefreshToken: false },
        db: { schema: "plates" },
      });
      const { data, error } = await db.auth.getUser(token);
      const email = data?.user?.email?.toLowerCase();
      if (error || !email) return null;
      // Members can read the members list and no one else can, so finding
      // yourself in it is the membership check.
      const { data: me } = await db.from("members").select("email").eq("email", email).maybeSingle();
      return { db, me: email, member: Boolean(me) };
    },
  })
);
