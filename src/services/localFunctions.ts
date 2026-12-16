import { FunctionsClient } from "@supabase/functions-js";

export const functions = new FunctionsClient(new URL("/api", window.location.origin).href);
