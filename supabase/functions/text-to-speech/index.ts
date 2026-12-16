import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { textToSpeech } from "./handler.ts";

serve((req) => textToSpeech(req, (name) => Deno.env.get(name)));
