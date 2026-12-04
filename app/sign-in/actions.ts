"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { safeNext } from "@/lib/auth/next-path";
import { query } from "@/lib/db";
import { supabaseAuthConfigured } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** `email` comes back so the form (which React empties after its action) shows it again. */
export type SignInState = { error?: string; email?: string };

const credentials = z.object({
  email: z.string().trim().email("Enter your email address."),
  password: z.string().min(1, "Enter your password."),
  next: z.string().optional(),
});

export async function signIn(_prev: SignInState, formData: FormData): Promise<SignInState> {
  const parsed = credentials.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    next: formData.get("next") ?? undefined,
  });
  const typed = String(formData.get("email") ?? "").slice(0, 200);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check your details.", email: typed };

  if (!supabaseAuthConfigured()) redirect(safeNext(parsed.data.next));

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });
  if (error) return { error: "That email and password don't match. Try again.", email: typed };
  const [profile] = data.user ? await query<{ role: string }>("select role from spiral.profiles where user_id = $1", [data.user.id]) : [];
  redirect(safeNext(parsed.data.next, profile?.role));
}

export async function signOut(): Promise<void> {
  if (supabaseAuthConfigured()) {
    const supabase = await createSupabaseServerClient();
    await supabase.auth.signOut();
  }
  redirect("/sign-in");
}
