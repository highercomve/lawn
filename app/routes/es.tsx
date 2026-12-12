import { createFileRoute } from "@tanstack/react-router";
import { STARTING_PRICE_USD } from "@/lib/plans";
import { homeLanguageLinks, seoHead } from "@/lib/seo";
import SpanishHomepage from "./-home-es";

export const Route = createFileRoute("/es")({
  head: () => {
    const head = seoHead({
      title: "cutroom — revisión de video para productoras y agencias",
      description: `Revisión de video para productoras audiovisuales y agencias de contenido. Sus clientes comentan en el cuadro exacto sin crear cuenta. Desde ${STARTING_PRICE_USD} USD al mes por equipo.`,
      path: "/es",
      ogImage: "/tour/cutroom-tour-poster.jpg",
    });

    return { ...head, links: [...head.links, ...homeLanguageLinks] };
  },
  component: SpanishHomepage,
});
