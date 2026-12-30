import { PostgrestClient } from "@supabase/postgrest-js";
import { SupabaseOtpChallengeStore } from "@splitin/in-app-otp/adapters/supabase";

export function createOtpStore(url: string, token: string) {
  const client = new PostgrestClient(url, { headers: { Authorization: `Bearer ${token}` } });
  return new SupabaseOtpChallengeStore({ client });
}
