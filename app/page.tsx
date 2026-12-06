"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AbyssNowPanel } from "./components/AbyssNowPanel";
import { PlayerSearch } from "./components/PlayerSearch";
import { supabase } from "../lib/supabase";


export default function Home() {
  const [userDisplayName, setUserDisplayName] = useState<string | null>(null);

  const resolveDisplayName = async (
    user: { id: string; email?: string | null; user_metadata?: { nickname?: string; display_name?: string } } | null
  ) => {
    if (!user) {
      setUserDisplayName(null);
      return;
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("nickname")
      .eq("id", user.id)
      .maybeSingle();

    setUserDisplayName(
      profile?.nickname ??
        (typeof user.user_metadata?.nickname === "string" ? user.user_metadata.nickname : null) ??
        (typeof user.user_metadata?.display_name === "string" ? user.user_metadata.display_name : null) ??
        user.email ??
        null
    );
  };

  useEffect(() => {
    let isMounted = true;

    const initSession = async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (isMounted) {
        await resolveDisplayName(session?.user ?? null);
      }
    };

    initSession();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      void resolveDisplayName(session?.user ?? null);
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, []);

  const handleLogout = async () => {
    await supabase.auth.signOut();
  };

  return (
    <main className="min-h-screen text-white">
      <section className="mx-auto flex w-full max-w-screen-2xl flex-col items-start justify-start px-4 pt-10 pb-16 text-left sm:px-6 md:px-8 md:pt-16 md:pb-24">
        <PlayerSearch />
        <h1 className="max-w-xl text-4xl font-bold leading-tight md:text-6xl">
          Драфтилка для батлів
        </h1>

        <p className="mt-6 max-w-lg text-base text-white/70 md:text-lg">
          Обирайте персонажів, яких маєте, зберігайте, створюйте кімнатку і нумо батлитись!
        </p>

        <div className="mt-10 flex flex-col gap-4 sm:flex-row">
          <Link
            href="/profile"
            className="rounded-2xl border border-white/20 bg-white/5 px-6 py-3 font-semibold text-white transition hover:bg-white/10"
          >
            Мій профіль
          </Link>

          <Link
            href="/room"
            className="rounded-2xl border border-violet-300/30 bg-violet-400/20 px-6 py-3 font-semibold text-violet-100 transition hover:bg-violet-400/30"
          >
            Створити або приєднатися до кімнати
          </Link>
        </div>

        <div className="mt-4 mb-8 flex flex-col items-center gap-3 sm:mb-0 sm:flex-row">
          {userDisplayName ? (
            <>
              <div className="rounded-2xl border border-emerald-300/25 bg-emerald-400/10 px-4 py-2 text-sm text-emerald-100">
                Ви увійшли як: {userDisplayName}
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="rounded-2xl border border-red-400/30 bg-red-500/15 px-6 py-2 font-semibold text-red-100 transition hover:bg-red-500/25"
              >
                Вийти
              </button>
            </>
          ) : (
            <Link
              href="/auth"
              className="rounded-2xl bg-white px-6 py-2 font-semibold text-slate-900 transition hover:scale-[1.02]"
            >
              Увійти
            </Link>
          )}
        </div>

      </section>

      <section className="mx-auto mt-0 w-full max-w-screen-2xl px-4 pb-16 sm:px-6 lg:px-8">
        <div className="mb-6 rounded-3xl border border-white/10 bg-white/5 p-6 shadow-xl backdrop-blur md:p-8">
          <h2 className="text-2xl font-bold md:text-3xl">Як грати?</h2>

          <div className="mt-6 grid grid-cols-1 gap-4 xl:grid-cols-4">
            <div className="h-full rounded-2xl border border-white/10 bg-black/15 p-4">
              <p className="text-xs uppercase tracking-[0.18em] text-violet-200/80">Крок 1</p>
              <h3 className="mt-2 text-lg font-semibold">Відмітьте, хто у вас є</h3>
              <p className="mt-2 text-sm text-white/70">
                На сторінці «Мій профіль» оберіть персонажів, які у вас є. Ростер збережеться у вашому акаунті.
              </p>
            </div>

            <div className="h-full rounded-2xl border border-white/10 bg-black/15 p-4">
              <p className="text-xs uppercase tracking-[0.18em] text-violet-200/80">Крок 2</p>
              <h3 className="mt-2 text-lg font-semibold">Створіть або приєднайтеся до кімнати</h3>
              <p className="mt-2 text-sm text-white/70">
                Один гравець створює кімнату, другий заходить по коду.
              </p>
            </div>

            <div className="h-full rounded-2xl border border-white/10 bg-black/15 p-4">
              <p className="text-xs uppercase tracking-[0.18em] text-violet-200/80">Крок 3</p>
              <h3 className="mt-2 text-lg font-semibold">Бани і піки</h3>
              <p className="mt-2 text-sm text-white/70">
                В залежності від режимів, ви баните персонажів гравцю/один одному. Після банів обирайте, ким гратимете, і переходьте до безодні!
              </p>
            </div>

            <div className="h-full rounded-2xl border border-white/10 bg-black/15 p-4">
              <p className="text-xs uppercase tracking-[0.18em] text-violet-200/80">Крок 4</p>
              <h3 className="mt-2 text-lg font-semibold">Налаштування</h3>
              <p className="mt-2 text-sm text-white/70">
                Кімнати можна налаштувати, деякі налаштування залежать від режиму. Можна налаштувати бани від 1 до 4 (в режимі "Два акаунти" - "1 бан на гравця"), таймер (без нього, 1-5 хв на хід). Загалом можна обрати 8 (16) персонажів, к-сть фіксована.
              </p>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="h-full rounded-2xl border border-white/10 bg-black/15 p-4">
              <h3 className="text-lg font-semibold">Один акаунт</h3>
              <p className="mt-2 text-sm text-white/70">
                Банимо і пікаємо на один акаунт, проходимо безодню по черзі на швидкість.
                Потім скидаємо драфт і повторюємо бани/піки вже на другий акаунт.
              </p>
            </div>

            <div className="h-full rounded-2xl border border-white/10 bg-black/15 p-4">
              <h3 className="text-lg font-semibold">Два акаунти</h3>
              <p className="mt-2 text-sm text-white/70">
                Кожен грає на своєму акаунті й проходить безодню на швидкість.
                Перед банами обираємо абсолютні, а потім звичайні імуни. Абсолютний імун можуть пікнути обидва гравці, а звичайний — лише той, хто його обрав. Обидва види імунів захищають від бану.
                Після піку №8 гравець 2 робить свій останній бан, потім банить гравець 1. Драфт продовжується з піку №9.
              </p>
            </div>
          </div>
        </div>

        <AbyssNowPanel className="mb-6" />
      </section>
    </main>
  );
}
