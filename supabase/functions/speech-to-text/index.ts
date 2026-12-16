import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { speechToText } from "./handler.ts";

serve((req) => speechToText(req, (name) => Deno.env.get(name)));
