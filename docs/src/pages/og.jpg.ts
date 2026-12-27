import { config } from "virtual:nimbus/config";
import { drawCard } from "./og/_card";

export const prerender = true;

// The site's card, for pages without one of their own.
export function GET() {
  return new Response(
    drawCard({
      path: "/",
      title: config.title,
      description: config.description,
    }),
    { headers: { "Content-Type": "image/jpeg" } },
  );
}
