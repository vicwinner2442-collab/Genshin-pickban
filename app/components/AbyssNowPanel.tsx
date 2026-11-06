import { ABYSS_NOW, type AbyssHalf } from "../../lib/abyss-now";
import { ViewportTooltip } from "./ViewportTooltip";

type AbyssNowPanelProps = {
  className?: string;
  defaultOpen?: boolean;
  collapsible?: boolean;
};

export function AbyssNowPanel({ className = "", defaultOpen = true, collapsible = false }: AbyssNowPanelProps) {
  const content = (
    <>
      {!collapsible && (
        <header className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
          <h2 className="text-2xl font-bold tracking-tight md:text-3xl">{ABYSS_NOW.title}</h2>
          <p className="text-xs text-white/50 sm:text-sm">{ABYSS_NOW.floor} · {ABYSS_NOW.cycle}</p>
        </header>
      )}

      <div className="mt-5 grid gap-4 md:grid-cols-2 md:gap-8">
        <div>
          <p className="text-xs font-medium text-violet-200/80">Посилення · Перша половина</p>
          <p className="mt-1.5 text-sm leading-relaxed text-white/60">{ABYSS_NOW.stageEffects.firstHalf}</p>
        </div>
        <div>
          <p className="text-xs font-medium text-violet-200/80">Посилення · Друга половина</p>
          <p className="mt-1.5 text-sm leading-relaxed text-white/60">{ABYSS_NOW.stageEffects.secondHalf}</p>
        </div>
      </div>

      <div className="mt-6 grid divide-y divide-white/10 border-t border-white/10 md:grid-cols-3 md:divide-x md:divide-y-0">
        {ABYSS_NOW.chambers.map((chamber) => (
          <article key={chamber.id} className="min-w-0 py-5 md:px-5 md:first:pl-0 md:last:pr-0 lg:px-7">
            <h3 className="mb-5 text-base font-semibold text-white/90">Зала {chamber.id}</h3>
            <div className="grid gap-6">
              <AbyssHalfList half={chamber.firstHalf} first />
              <AbyssHalfList half={chamber.secondHalf} />
            </div>
          </article>
        ))}
      </div>
    </>
  );

  const panelClassName = `rounded-3xl border border-white/10 bg-slate-950/35 p-5 backdrop-blur-sm md:p-8 ${className}`;

  if (collapsible) {
    return (
      <details className={`group/abyss ${panelClassName}`} open={defaultOpen}>
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-2 rounded-md focus-visible:outline-2 focus-visible:outline-violet-300 [&::-webkit-details-marker]:hidden">
          <span className="text-lg font-semibold md:text-xl">{ABYSS_NOW.title}</span>
          <span className="text-xs text-white/50 sm:text-sm">{ABYSS_NOW.floor} · {ABYSS_NOW.cycle}</span>
          <svg aria-hidden="true" className="ml-auto shrink-0 text-white/50 transition-transform group-open/abyss:rotate-180" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="m6 9 6 6 6-6" /></svg>
        </summary>
        {content}
      </details>
    );
  }

  return <section aria-label={ABYSS_NOW.title} className={panelClassName}>{content}</section>;
}

function AbyssHalfList({ half, first = false }: { half: AbyssHalf; first?: boolean }) {
  return (
    <section className={first ? "md:min-h-[148px]" : ""}>
      <h4 className="mb-3 text-xs font-medium text-white/45">{half.label}</h4>
      <div className="space-y-2">
        {half.enemies.map((enemy) => (
          <ViewportTooltip
            key={enemy.name}
            content={(
              <>
                <p className="text-xs font-semibold">{enemy.name}</p>
                <p className="mt-1 text-[11px] text-white/70">
                  Lv. {enemy.level} · HP: {enemy.hp}
                  {enemy.count ? ` · Кількість: ${enemy.count}` : ""}
                </p>
                <p className="mt-2 text-[11px] font-semibold text-cyan-100/85">{enemy.hoverTitle}</p>
                <p className="mt-1 text-xs leading-6 text-white/75">{enemy.hoverDescription}</p>
              </>
            )}
          >
            <div className="flex min-h-[76px] items-center gap-3 rounded-xl py-2 transition hover:bg-white/[0.035]">
              <div className="relative h-12 w-12 shrink-0 rounded-xl bg-white/5">
                <img src={enemy.icon} alt="" loading="lazy" width={48} height={48} className="h-full w-full rounded-xl object-cover" />
                {enemy.count ? <span className="absolute -bottom-1 -right-1 rounded bg-slate-800 px-1 text-[10px] text-white/80">×{enemy.count}</span> : null}
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium leading-snug text-white/90">{enemy.name}</p>
                <p className="mt-1 text-xs leading-relaxed text-white/45">Lv. {enemy.level} <span className="mx-1 text-white/20">·</span> HP {enemy.hp}</p>
              </div>
            </div>
          </ViewportTooltip>
        ))}
      </div>
    </section>
  );
}
