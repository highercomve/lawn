import { Link } from "@tanstack/react-router";
import { Logo } from "@/components/Logo";
import { MarketingLayout } from "@/components/MarketingLayout";
import { ReviewPreview } from "@/components/ReviewPreview";
import { PLANS, STARTING_PRICE_USD, TRIAL_DAYS } from "@/lib/plans";

const trial = `Prueba de ${TRIAL_DAYS} días, sin tarjeta`;

const previewComments = [
  {
    pin: 1,
    time: "00:24",
    who: "Ana · cliente",
    text: "¿Podemos darle un tono más cálido a esta toma?",
  },
  {
    pin: 2,
    time: "01:12",
    who: "Ana · cliente",
    text: "Aumenten el tamaño del logo un 10 % aquí.",
  },
];

const steps = [
  {
    title: "Suban el corte",
    description:
      "Arrastren el video a cutroom. Lo procesamos para que se reproduzca con fluidez en el navegador.",
  },
  {
    title: "Compartan el enlace",
    description: "Envíen un enlace al cliente. Puede abrirlo y ver el corte sin crear cuenta.",
  },
  {
    title: "Revisen los comentarios",
    description:
      "Cada comentario queda en el cuadro exacto. Pueden marcarlo como resuelto o exportarlo en CSV.",
  },
];

const features = [
  {
    title: "Enlaces privados",
    description: "Agreguen una contraseña o una fecha de vencimiento al enlace de revisión.",
  },
  {
    title: "Archivos junto al corte",
    description:
      "Guarden el material en bruto, los logos y la música en cada proyecto. Al subir carpetas completas se conserva su estructura.",
  },
  {
    title: "Miembros y proyectos ilimitados",
    description:
      "Sumen a editores, productores y colaboradores externos con un solo precio mensual para todo el equipo.",
  },
  {
    title: "Aplicación de escritorio",
    description:
      "Incluida en todos los planes para Windows, macOS y Linux. Sus clientes siguen revisando desde el navegador.",
  },
];

const faq = [
  {
    question: "¿Mis clientes necesitan una cuenta?",
    answer:
      "No. Abren el enlace, reproducen el corte y dejan comentarios en el cuadro exacto con solo escribir su nombre.",
  },
  {
    question: "¿Cómo funciona la prueba?",
    answer: `Su primer equipo tiene una prueba de ${TRIAL_DAYS} días, sin tarjeta, con el plan Basic. Hay una prueba por persona. Al terminar, pueden elegir un plan para seguir usando cutroom.`,
  },
  {
    question: "¿Qué pasa si alcanzo el límite de almacenamiento?",
    answer:
      "Las cargas se pausan hasta que liberen espacio o cambien a un plan con más almacenamiento. Sus archivos se conservan.",
  },
  {
    question: "¿Puedo pedir un reembolso?",
    answer:
      "Sí. Pueden solicitar un reembolso completo desde la configuración del equipo dentro de los 14 días posteriores al primer pago. La garantía aplica una vez por persona.",
  },
];

const sectionTitle = "text-4xl leading-none font-black tracking-tighter uppercase md:text-6xl";
const linkClass = "underline underline-offset-4 hover:text-[#2d5a2d]";

function TrialLink() {
  return (
    <Link
      to="/sign-up"
      className="inline-flex items-center justify-center border-2 border-[#1a1a1a] bg-[#2d5a2d] px-6 py-4 text-center text-sm font-black text-[#f0f0e8] uppercase shadow-[6px_6px_0px_0px_#1a1a1a] transition-colors hover:bg-[#3a6a3a] md:text-base"
    >
      Iniciar prueba gratis →
    </Link>
  );
}

function SpanishNav() {
  return (
    <nav
      aria-label="Navegación principal"
      className="sticky top-0 z-50 border-b-2 border-[#1a1a1a] bg-[#f0f0e8]"
    >
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 px-4 md:h-16 md:px-10">
        <Link to="/es" aria-label="Inicio de cutroom">
          <Logo />
        </Link>
        <div className="flex items-center gap-4 text-xs font-bold md:gap-7 md:text-sm">
          <a href="#precios" className={linkClass}>
            Precios
          </a>
          <Link to="/sign-in" className={linkClass}>
            Iniciar sesión
          </Link>
          <Link to="/" lang="en" hrefLang="en" className={linkClass}>
            English
          </Link>
        </div>
      </div>
    </nav>
  );
}

function SpanishFooter() {
  return (
    <footer className="border-t-2 border-[#1a1a1a] bg-[#1a1a1a] py-10 text-[#f0f0e8]">
      <div className="mx-auto flex max-w-7xl flex-col gap-5 px-4 text-sm md:flex-row md:items-center md:justify-between md:px-10">
        <Logo size="lg" />
        <p>
          Desarrollado y operado por{" "}
          <a
            href="https://devcrowd.it/"
            className="underline underline-offset-4 hover:text-[#7cb87c]"
          >
            DevCrowdIT
          </a>
          .
        </p>
        <a
          href="mailto:support@devcrowd.it"
          className="underline underline-offset-4 hover:text-[#7cb87c]"
        >
          support@devcrowd.it
        </a>
      </div>
    </footer>
  );
}

export default function SpanishHomepage() {
  return (
    <MarketingLayout navigation={<SpanishNav />} footer={<SpanishFooter />}>
      <section className="border-b-2 border-[#1a1a1a]">
        <div className="mx-auto grid max-w-7xl items-center gap-10 px-4 pt-10 pb-12 md:px-10 md:py-24 lg:grid-cols-[1fr_1.1fr] lg:gap-16">
          <div>
            <p className="text-xs font-extrabold tracking-wider text-[#2d5a2d] uppercase md:text-[13px]">
              Revisión de video para productoras audiovisuales y agencias de contenido
            </p>
            <h1 className="mt-4 text-[40px] leading-[0.98] font-black tracking-[-0.05em] md:text-[64px]">
              Comentarios en el{" "}
              <span className="bg-[linear-gradient(transparent_72%,#7cb87c_72%)]">
                cuadro exacto
              </span>
              .
            </h1>
            <p className="mt-5 max-w-[34em] text-base leading-relaxed md:mt-6 md:text-lg">
              Suban un corte y envíen un enlace. Sus clientes pueden ver el video y dejar
              comentarios en el navegador sin crear cuenta.
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-5 md:mt-9">
              <TrialLink />
              <a href="#tour" className={`text-sm font-bold ${linkClass}`}>
                Ver el recorrido de 37 s
              </a>
            </div>
            <p className="mt-5 text-sm leading-relaxed text-[#3a3a36]">
              {trial}. Planes desde <strong>{STARTING_PRICE_USD} USD al mes</strong> para todo el
              equipo.
            </p>
          </div>
          <ReviewPreview
            description="Ejemplo de un comentario del cliente marcado sobre el logo en el cuadro del minuto 01:12"
            commentCount="2 comentarios"
            comments={previewComments}
          />
        </div>
      </section>

      <section className="border-b-2 border-[#1a1a1a] bg-[#e8e8e0] py-16 md:py-28">
        <div className="mx-auto max-w-7xl px-4 md:px-10">
          <h2 className={sectionTitle}>Cómo funciona</h2>
          <ol className="mt-12 grid gap-5 md:grid-cols-3 md:gap-8">
            {steps.map((step, index) => (
              <li
                key={step.title}
                className="flex gap-5 border-2 border-[#1a1a1a] bg-[#f0f0e8] p-5 shadow-[8px_8px_0px_0px_#1a1a1a] md:flex-col md:p-8"
              >
                <span
                  aria-hidden="true"
                  className="flex size-12 shrink-0 items-center justify-center bg-[#1a1a1a] text-2xl font-black text-[#f0f0e8]"
                >
                  {index + 1}
                </span>
                <div>
                  <h3 className="text-2xl font-black tracking-tighter text-[#2d5a2d] uppercase">
                    {step.title}
                  </h3>
                  <p className="mt-2 leading-relaxed">{step.description}</p>
                </div>
              </li>
            ))}
          </ol>
          <figure id="tour" className="mx-auto mt-12 max-w-5xl scroll-mt-24 md:mt-20">
            <video
              className="block aspect-video w-full border-2 border-[#1a1a1a] bg-[#1a1a1a] shadow-[8px_8px_0px_0px_#1a1a1a]"
              src="/tour/cutroom-tour.mp4"
              poster="/tour/cutroom-tour-poster.jpg"
              controls
              playsInline
              preload="none"
              width={1920}
              height={1080}
              aria-label="Recorrido de cutroom en 37 segundos"
              aria-describedby="tour-caption"
            >
              <a href="/tour/cutroom-tour.mp4">Ver el recorrido de cutroom (MP4)</a>
            </video>
            <figcaption
              id="tour-caption"
              className="mt-5 text-sm leading-relaxed text-[#3a3a36] md:text-base"
            >
              <strong>Recorrido de 37 segundos en inglés.</strong> Un editor sube el corte y
              comparte el enlace, el cliente comenta con solo escribir su nombre y el editor ve el
              comentario en el cuadro exacto. Se puede seguir sin sonido.
            </figcaption>
          </figure>
        </div>
      </section>

      <section className="border-b-2 border-[#1a1a1a] bg-[#1a1a1a] py-16 text-[#f0f0e8] md:py-28">
        <div className="mx-auto max-w-7xl px-4 md:px-10">
          <h2 className={sectionTitle}>Todo para la revisión</h2>
          <ul className="mt-12 grid grid-cols-1 gap-px border-2 border-[#f0f0e8] bg-[#f0f0e8] sm:grid-cols-2">
            {features.map((feature) => (
              <li key={feature.title} className="bg-[#1a1a1a] p-5 md:p-8">
                <h3 className="text-xl font-black tracking-tight text-[#7cb87c] uppercase">
                  {feature.title}
                </h3>
                <p className="mt-2 leading-relaxed text-[#d0d0c8]">{feature.description}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section
        id="precios"
        className="scroll-mt-16 border-b-2 border-[#1a1a1a] bg-[#e8e8e0] py-16 md:py-28"
      >
        <div className="mx-auto max-w-7xl px-4 md:px-10">
          <h2 className={sectionTitle}>Precios</h2>
          <p className="mt-5 max-w-3xl text-lg leading-relaxed">
            Un precio mensual para todo el equipo. Todos los planes incluyen miembros y proyectos
            ilimitados.
          </p>
          <ul className="mt-10 grid gap-6 md:grid-cols-3 md:gap-8">
            {PLANS.map((plan) => (
              <li
                key={plan.id}
                className={`border-2 border-[#1a1a1a] p-6 shadow-[8px_8px_0px_0px_#1a1a1a] md:p-8 ${plan.id === "pro" ? "bg-[#1a1a1a] text-[#f0f0e8]" : "bg-[#f0f0e8]"}`}
              >
                <h3 className="text-xl font-bold tracking-widest uppercase">{plan.name}</h3>
                <p className="mt-3 text-5xl font-black tracking-tighter">
                  {plan.priceUsd} <span className="text-base tracking-normal">USD al mes</span>
                </p>
                <p className="mt-2 font-bold">{plan.storage} de almacenamiento</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="border-b-2 border-[#1a1a1a] py-16 md:py-28">
        <div className="mx-auto max-w-4xl px-4 md:px-10">
          <h2 className={sectionTitle}>Preguntas frecuentes</h2>
          <dl className="mt-12 divide-y-2 divide-[#1a1a1a] border-y-2 border-[#1a1a1a]">
            {faq.map(({ question, answer }) => (
              <div key={question} className="py-6 md:py-8">
                <dt className="text-xl font-black tracking-tight md:text-2xl">{question}</dt>
                <dd className="mt-2 leading-relaxed text-[#3a3a36]">{answer}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section className="px-4 py-20 text-center md:py-32">
        <h2 className={sectionTitle}>
          Revisen su próximo corte con <span className="normal-case">cutroom</span>
        </h2>
        <p className="mt-5 mb-8 text-lg">{trial}.</p>
        <TrialLink />
      </section>
    </MarketingLayout>
  );
}
