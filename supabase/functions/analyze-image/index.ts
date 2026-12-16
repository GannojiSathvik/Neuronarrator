import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { analyzeImage } from "./handler.ts";

serve((req) => analyzeImage(req, (name) => Deno.env.get(name)));
