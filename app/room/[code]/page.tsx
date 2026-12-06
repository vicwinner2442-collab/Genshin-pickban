"use client";

import Image from "next/image";
import Link from "next/link";
import { RealtimeChannel } from "@supabase/supabase-js";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ResponsiveFilters } from "../../components/ResponsiveFilters";
import { AbyssNowPanel } from "../../components/AbyssNowPanel";
import { getCharacterImageUrl } from "../../../lib/character-image";
import { supabase } from "../../../lib/supabase";

type DraftMode = "single_roster" | "dual_roster";
type TurnRole = "host" | "guest";
type ImmunityPhase = "absolute_immunity" | "ordinary_immunity";
type DraftPhase = ImmunityPhase | "ban" | "pick" | "done";
type SelectionType = Exclude<DraftPhase, "done">;
type BanStage = "opening" | "mid_draft";
const MID_DRAFT_BAN_AFTER_PICK = 8;
// Each set of eight uses 1–2–2–2–1; the second set starts with the other player.
const DUAL_ROSTER_PICK_STEP_COUNTS = [1, 2, 2, 2, 1, 1, 2, 2, 2, 1] as const;
const SINGLE_ROSTER_PICK_TURNS: TurnRole[] = ["guest", "host", "host", "guest", "guest", "host", "host", "guest"];
const ELEMENTS = ["Піро", "Гідро", "Кріо", "Електро", "Анемо", "Гео", "Дендро"] as const;
const RARITIES = ["5", "4"] as const;
const SORT_OPTIONS = [
  { value: "level_desc", label: "Від більшого рівня до меншого" },
  { value: "level_asc", label: "Від меншого рівня до більшого" },
  { value: "constellation_desc", label: "Від більшої кількості сузір'їв" },
  { value: "constellation_asc", label: "Від меншої кількості сузір'їв" },
] as const;
type SortOption = (typeof SORT_OPTIONS)[number]["value"];
const DEFAULT_SORT: SortOption = "level_desc";

type Room = {
  code: string;
  host_user_id: string;
  status: string | null;
  ban_count: number | null;
  pick_count: number | null;
  immunity_count: number | null;
  turn_timer_seconds: number | null;
  draft_mode: DraftMode | null;
  draft_state: unknown;
  created_at?: string;
};

type RoomPlayer = {
  user_id: string;
  display_name: string | null;
  role: string | null;
  created_at: string | null;
};

type Profile = {
  id: string;
  nickname: string;
};

type UserCharacter = {
  user_id: string;
  character_slug: string;
  constellation: number | null;
  level: number | null;
};

type CharacterName = {
  slug: string;
  name: string;
  element: string | null;
  rarity: number | null;
  image_path: string | null;
};

type PlayerCharacter = {
  slug: string;
  name: string;
  element: string | null;
  rarity: number | null;
  constellation: number;
  level: number;
  imagePath: string | null;
};

type RosterFilters = {
  search: string;
  element: string;
  rarity: string;
  sort: SortOption;
};

type DraftSelection = {
  actor_user_id: string;
  source_user_id: string;
  character_slug: string;
  character_name: string;
  constellation: number;
  level: number;
  image_path: string | null;
  ban_stage?: BanStage;
};

type DraftState = {
  target_user_id: string | null;
  turn_started_at: string | null;
  ready_user_ids: string[];
  first_turn_user_id: string | null;
  immunity_limits: { ordinary: number; absolute: number } | null;
  ordinary_immunities: DraftSelection[];
  immunities: DraftSelection[];
  bans: DraftSelection[];
  picks: DraftSelection[];
};

type IndexedDraftSelection = {
  selection: DraftSelection;
  index: number;
};

const EMPTY_DRAFT: DraftState = {
  target_user_id: null,
  turn_started_at: null,
  ready_user_ids: [],
  first_turn_user_id: null,
  immunity_limits: null,
  ordinary_immunities: [],
  immunities: [],
  bans: [],
  picks: [],
};

const EMPTY_ROSTER_FILTERS: RosterFilters = {
  search: "",
  element: "all",
  rarity: "all",
  sort: DEFAULT_SORT,
};

const ELEMENT_LABELS: Record<string, (typeof ELEMENTS)[number]> = {
  Pyro: "Піро",
  "Піро": "Піро",
  Hydro: "Гідро",
  "Гідро": "Гідро",
  Cryo: "Кріо",
  "Кріо": "Кріо",
  Electro: "Електро",
  "Електро": "Електро",
  Anemo: "Анемо",
  "Анемо": "Анемо",
  Geo: "Гео",
  "Гео": "Гео",
  Dendro: "Дендро",
  "Дендро": "Дендро",
};

function formatRoomError(error: { message: string; code?: string } | null) {
  if (!error) return "";

  if (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    /Could not find the table 'public\.(rooms|room_players)' in the schema cache/i.test(error.message)
  ) {
    return 'У БД немає таблиць кімнат. Створи "rooms" та "room_players" у Supabase.';
  }

  if (error.code === "42703" && /(ban_count|pick_count|turn_timer_seconds|draft_mode|draft_state|immunity_count)/i.test(error.message)) {
    return 'У таблиці "rooms" бракує нових колонок налаштувань. Запусти оновлений SQL зі схеми (rooms-schema.sql).';
  }

  if (/update_room_draft_state_if_current/i.test(error.message)) {
    return 'У Supabase ще немає функції для безпечного збереження драфту. Запусти оновлений SQL зі схеми "rooms-schema.sql".';
  }

  return error.message;
}

function getDisplayName(player: RoomPlayer | null) {
  if (!player) return "";
  return player.display_name?.trim() || player.user_id.slice(0, 8);
}

function getLocalizedElement(element: string | null) {
  if (!element) return null;
  return ELEMENT_LABELS[element] ?? element;
}

function normalizeDraftState(raw: unknown, mode: DraftMode, banLimit: number, pickLimit: number): DraftState {
  if (!raw || typeof raw !== "object") {
    return EMPTY_DRAFT;
  }

  const objectValue = raw as {
    target_user_id?: unknown;
    turn_started_at?: unknown;
    ready_user_ids?: unknown;
    first_turn_user_id?: unknown;
    immunity_limits?: { ordinary?: unknown; absolute?: unknown } | null;
    ordinary_immunities?: unknown;
    immunities?: unknown;
    bans?: unknown;
    picks?: unknown;
  };
  const { ordinary, absolute } = objectValue.immunity_limits ?? {};
  const immunityLimits = mode === "dual_roster" &&
    (ordinary === 1 || ordinary === 2 || ordinary === 3) && (absolute === 1 || absolute === 2)
    ? { ordinary, absolute }
    : null;
  const rawOrdinaryImmunities = Array.isArray(objectValue.ordinary_immunities) ? objectValue.ordinary_immunities : [];
  const rawImmunities = Array.isArray(objectValue.immunities) ? objectValue.immunities : [];
  const rawBans = Array.isArray(objectValue.bans) ? objectValue.bans : [];
  const rawPicks = Array.isArray(objectValue.picks) ? objectValue.picks : [];
  const rawReadyUserIds = Array.isArray(objectValue.ready_user_ids) ? objectValue.ready_user_ids : [];
  const targetUserId = typeof objectValue.target_user_id === "string" ? objectValue.target_user_id : null;
  const turnStartedAt = typeof objectValue.turn_started_at === "string" ? objectValue.turn_started_at : null;
  const firstTurnUserId = typeof objectValue.first_turn_user_id === "string" ? objectValue.first_turn_user_id : null;
  const readyUserIds = Array.from(
    new Set(rawReadyUserIds.filter((item): item is string => typeof item === "string" && item.length > 0))
  );

  const immunities = rawImmunities
    .filter((item): item is DraftSelection => typeof item === "object" && item !== null)
    .slice(0, mode === "dual_roster" ? (immunityLimits?.absolute ?? 1) * 2 : 0);
  const ordinaryImmunities = rawOrdinaryImmunities
    .filter((item): item is DraftSelection => typeof item === "object" && item !== null)
    .slice(0, (immunityLimits?.ordinary ?? 0) * 2);
  const openingBansPerPlayer = banLimit / 2 - 1;
  const banCountsByActor = new Map<string, number>();
  const bans = rawBans
    .filter((item): item is DraftSelection => typeof item === "object" && item !== null)
    .slice(0, banLimit)
    .map((item): DraftSelection => {
      if (mode !== "dual_roster") return item;
      // Older rooms saved all bans in a single opening round.
      const priorBans = banCountsByActor.get(item.actor_user_id) ?? 0;
      const stage = item.ban_stage ?? (priorBans < openingBansPerPlayer ? "opening" : "mid_draft");
      if (stage === "opening") banCountsByActor.set(item.actor_user_id, priorBans + 1);
      return item.ban_stage ? item : { ...item, ban_stage: stage };
    });
  const picks = rawPicks
    .filter((item): item is DraftSelection => typeof item === "object" && item !== null)
    .slice(0, pickLimit);

  return {
    target_user_id: targetUserId,
    turn_started_at: turnStartedAt,
    ready_user_ids: readyUserIds,
    first_turn_user_id: firstTurnUserId,
    immunity_limits: immunityLimits,
    ordinary_immunities: ordinaryImmunities,
    immunities,
    bans,
    picks,
  };
}

function getDualRosterPickTurns(starterRole: TurnRole): Array<{ role: TurnRole; count: number }> {
  const otherRole: TurnRole = starterRole === "host" ? "guest" : "host";
  return DUAL_ROSTER_PICK_STEP_COUNTS.map((count, index) => ({
    role: index % 2 === 0 ? starterRole : otherRole,
    count,
  }));
}

function getSingleRosterPickRole(picksCount: number): TurnRole {
  if (picksCount < SINGLE_ROSTER_PICK_TURNS.length) {
    return SINGLE_ROSTER_PICK_TURNS[picksCount];
  }

  return picksCount % 2 === 0 ? "host" : "guest";
}

function getSingleRosterPickTurnState(picksCount: number, pickLimit: number) {
  if (picksCount >= pickLimit) return null;

  const role = getSingleRosterPickRole(picksCount);
  let stepStart = picksCount;
  let stepEnd = picksCount + 1;

  while (stepStart > 0 && getSingleRosterPickRole(stepStart - 1) === role) {
    stepStart -= 1;
  }

  while (stepEnd < pickLimit && getSingleRosterPickRole(stepEnd) === role) {
    stepEnd += 1;
  }

  return {
    role,
    count: stepEnd - stepStart,
    stepStart,
  };
}

function getDualRosterPickTurnState(picksCount: number, turns: Array<{ role: TurnRole; count: number }>) {
  let consumedPicks = 0;

  for (let index = 0; index < turns.length; index += 1) {
    const step = turns[index];
    const stepStart = consumedPicks;
    const stepEnd = consumedPicks + step.count;
    if (picksCount < stepEnd) {
      return {
        turnIndex: index,
        role: step.role,
        count: step.count,
        stepStart,
      };
    }
    consumedPicks = stepEnd;
  }

  return null;
}

export default function RoomPage() {
  const router = useRouter();
  const params = useParams<{ code: string }>();
  const roomCode = useMemo(() => String(params?.code ?? "").toUpperCase(), [params?.code]);

  const [userId, setUserId] = useState<string>("");
  const [room, setRoom] = useState<Room | null>(null);
  const [players, setPlayers] = useState<RoomPlayer[]>([]);
  const [playerCharacters, setPlayerCharacters] = useState<Record<string, PlayerCharacter[]>>({});
  const [rosterFiltersByPlayer, setRosterFiltersByPlayer] = useState<Record<string, RosterFilters>>({});
  const [mobileDraftView, setMobileDraftView] = useState<"characters" | "selections">("characters");
  const [loading, setLoading] = useState(true);
  const [savingDraft, setSavingDraft] = useState(false);
  const [message, setMessage] = useState("");
  const [nowTs, setNowTs] = useState<number>(() => Date.now());
  const autoTurnLockRef = useRef<string>("");
  const draftWriteInFlightRef = useRef(false);
  const loadedParticipantsRef = useRef<string | null>(null);
  const participantsSyncInFlightRef = useRef(false);

  const isHost = room?.host_user_id === userId;

  const getRosterFilters = (playerId: string): RosterFilters => rosterFiltersByPlayer[playerId] ?? EMPTY_ROSTER_FILTERS;

  const updateRosterFilters = (playerId: string, patch: Partial<RosterFilters>) => {
    setRosterFiltersByPlayer((prev) => ({
      ...prev,
      [playerId]: {
        ...(prev[playerId] ?? EMPTY_ROSTER_FILTERS),
        ...patch,
      },
    }));
  };

  const clearRosterFilters = (playerId: string) => {
    setRosterFiltersByPlayer((prev) => ({
      ...prev,
      [playerId]: EMPTY_ROSTER_FILTERS,
    }));
  };

  const filterRosterCharacters = (characters: PlayerCharacter[], filters: RosterFilters) => {
    const normalizedSearch = filters.search.trim().toLowerCase();

    const filtered = characters.filter((character) => {
      const matchesSearch = normalizedSearch.length === 0 || character.name.toLowerCase().includes(normalizedSearch);
      const matchesElement = filters.element === "all" || getLocalizedElement(character.element) === filters.element;
      const matchesRarity = filters.rarity === "all" || String(character.rarity ?? "") === filters.rarity;

      return matchesSearch && matchesElement && matchesRarity;
    });

    return [...filtered].sort((a, b) => {
      // Sort by rarity descending (5* above 4*)
      const aRarity = a.rarity ?? 0;
      const bRarity = b.rarity ?? 0;
      if (aRarity !== bRarity) {
        return bRarity - aRarity;
      }

      const [sortField, sortDirection] = filters.sort.split("_") as ["level" | "constellation", "asc" | "desc"];
      const aValue = sortField === "level" ? a.level : a.constellation;
      const bValue = sortField === "level" ? b.level : b.constellation;
      const valueSort = sortDirection === "asc" ? aValue - bValue : bValue - aValue;

      if (valueSort !== 0) return valueSort;
      return a.name.localeCompare(b.name, "uk");
    });
  };

  const draftMode: DraftMode = room?.draft_mode === "dual_roster" ? "dual_roster" : "single_roster";
  const banPerPlayer = Math.max(1, room?.ban_count ?? 2);
  const banLimit = draftMode === "dual_roster" ? banPerPlayer * 2 : banPerPlayer;
  const openingBanLimit = draftMode === "dual_roster" ? banLimit - 2 : banLimit;
  const pickLimit = draftMode === "dual_roster" ? 16 : 8;
  const draft = useMemo(
    () => normalizeDraftState(room?.draft_state, draftMode, banLimit, pickLimit),
    [room?.draft_state, draftMode, banLimit, pickLimit]
  );
  // Rooms created before configurable limits had one absolute immunity per player.
  const absoluteImmunityCount = draft.immunity_limits?.absolute ?? 1;
  const ordinaryImmunityCount = draft.immunity_limits?.ordinary ?? 0;

  const sortedPlayers = useMemo(() => {
    if (!room) return players;

    return [...players].sort((a, b) => {
      if (a.user_id === room.host_user_id) return -1;
      if (b.user_id === room.host_user_id) return 1;
      return 0;
    });
  }, [players, room]);

  const hostPlayer = useMemo(
    () => sortedPlayers.find((player) => player.user_id === room?.host_user_id) ?? null,
    [sortedPlayers, room?.host_user_id]
  );

  const guestPlayer = useMemo(
    () => sortedPlayers.find((player) => room && player.user_id !== room.host_user_id) ?? null,
    [sortedPlayers, room]
  );

  const getSelectionActorName = (selection: DraftSelection) => {
    const actor = sortedPlayers.find((player) => player.user_id === selection.actor_user_id) ?? null;
    return getDisplayName(actor) || selection.actor_user_id.slice(0, 8);
  };

  const hasGuest = Boolean(guestPlayer);
  const timerEnabled = (room?.turn_timer_seconds ?? 0) > 0;
  const participantUserIds = useMemo(
    () => [hostPlayer?.user_id, guestPlayer?.user_id].filter((id): id is string => Boolean(id)),
    [hostPlayer?.user_id, guestPlayer?.user_id]
  );
  const firstTurnUserId = useMemo(() => {
    if (!hasGuest) return hostPlayer?.user_id ?? null;
    if (draftMode === "single_roster") {
      const targetUserId = draft.target_user_id ?? hostPlayer?.user_id ?? null;
      if (targetUserId === hostPlayer?.user_id) return guestPlayer?.user_id ?? null;
      if (targetUserId === guestPlayer?.user_id) return hostPlayer?.user_id ?? null;
    }
    if (draft.first_turn_user_id && participantUserIds.includes(draft.first_turn_user_id)) {
      return draft.first_turn_user_id;
    }
    return guestPlayer?.user_id ?? hostPlayer?.user_id ?? null;
  }, [
    hasGuest,
    draftMode,
    hostPlayer?.user_id,
    guestPlayer?.user_id,
    participantUserIds,
    draft.first_turn_user_id,
    draft.target_user_id,
  ]);
  const firstTurnRole: TurnRole = firstTurnUserId === hostPlayer?.user_id ? "host" : "guest";
  const oppositeTurnRole: TurnRole = firstTurnRole === "host" ? "guest" : "host";
  const dualRosterPickTurns = useMemo(() => getDualRosterPickTurns(firstTurnRole), [firstTurnRole]);
  const readyUserIds = useMemo(() => {
    const allowed = new Set(participantUserIds);
    return draft.ready_user_ids.filter((id) => allowed.has(id));
  }, [draft.ready_user_ids, participantUserIds]);
  const bothPlayersReady = useMemo(() => {
    if (!timerEnabled) return true;
    if (!hasGuest || participantUserIds.length < 2) return false;
    return participantUserIds.every((id) => readyUserIds.includes(id));
  }, [timerEnabled, hasGuest, participantUserIds, readyUserIds]);
  const waitingForReady = timerEnabled && !bothPlayersReady;
  const isCurrentUserReady = Boolean(userId) && readyUserIds.includes(userId);

  const myRole: TurnRole | "observer" = !room
    ? "observer"
    : userId === room.host_user_id
    ? "host"
    : hasGuest && userId === guestPlayer?.user_id
    ? "guest"
    : "observer";

  const openingBans = useMemo(() => draft.bans.filter((item) => item.ban_stage !== "mid_draft"), [draft.bans]);
  const midDraftBans = useMemo(() => draft.bans.filter((item) => item.ban_stage === "mid_draft"), [draft.bans]);
  const banStage: BanStage | null =
    openingBans.length < openingBanLimit
      ? "opening"
      : draftMode === "dual_roster" && draft.picks.length >= MID_DRAFT_BAN_AFTER_PICK && midDraftBans.length < 2
      ? "mid_draft"
      : null;

  const phase: DraftPhase =
    draftMode === "dual_roster" && draft.immunities.length < absoluteImmunityCount * 2
      ? "absolute_immunity"
      : draftMode === "dual_roster" && draft.ordinary_immunities.length < ordinaryImmunityCount * 2
      ? "ordinary_immunity"
      : banStage
      ? "ban"
      : draft.picks.length < pickLimit
      ? "pick"
      : "done";

  const singlePickTurnState = useMemo(() => {
    if (draftMode !== "single_roster" || phase !== "pick") return null;
    return getSingleRosterPickTurnState(draft.picks.length, pickLimit);
  }, [draftMode, phase, draft.picks.length, pickLimit]);

  const dualPickTurnState = useMemo(() => {
    if (draftMode !== "dual_roster" || phase !== "pick") return null;
    return getDualRosterPickTurnState(draft.picks.length, dualRosterPickTurns);
  }, [draftMode, phase, draft.picks.length, dualRosterPickTurns]);

  const turnRole: TurnRole | null = useMemo(() => {
    if (phase === "done" || !hostPlayer || !hasGuest) return null;

    if (phase === "absolute_immunity" || phase === "ordinary_immunity") {
      const selections = phase === "absolute_immunity" ? draft.immunities : draft.ordinary_immunities;
      const hostSelections = selections.filter((item) => item.actor_user_id === hostPlayer.user_id).length;
      const firstPlayerSelections = firstTurnRole === "host" ? hostSelections : selections.length - hostSelections;
      return firstPlayerSelections * 2 <= selections.length ? firstTurnRole : oppositeTurnRole;
    }

    if (phase === "ban") {
      if (draftMode === "single_roster") {
        return openingBans.length % 2 === 0 ? firstTurnRole : oppositeTurnRole;
      }
      if (banStage === "mid_draft") {
        return midDraftBans.some((item) => item.actor_user_id !== hostPlayer.user_id) ? "host" : "guest";
      }
      const firstPlayerBans = openingBans.filter(
        (item) => (item.actor_user_id === hostPlayer.user_id) === (firstTurnRole === "host")
      ).length;
      return firstPlayerBans * 2 <= openingBans.length ? firstTurnRole : oppositeTurnRole;
    }

    if (draftMode === "dual_roster") {
      return dualPickTurnState?.role ?? null;
    }

    return singlePickTurnState?.role ?? getSingleRosterPickRole(draft.picks.length);
  }, [
    phase,
    hasGuest,
    hostPlayer,
    draft.immunities,
    draft.ordinary_immunities,
    openingBans,
    midDraftBans,
    banStage,
    draft.picks.length,
    draftMode,
    dualPickTurnState,
    singlePickTurnState,
    firstTurnRole,
    oppositeTurnRole,
  ]);

  const absoluteImmunitySlugs = useMemo(
    () => new Set(draft.immunities.map((item) => item.character_slug)),
    [draft.immunities]
  );
  const ordinaryImmunityOwners = useMemo(
    () => new Map(draft.ordinary_immunities.map((item) => [item.character_slug, item.actor_user_id])),
    [draft.ordinary_immunities]
  );
  const getCharacterSelectionError = useCallback((slug: string, actorUserId: string) => {
    const hasAbsoluteImmunity = absoluteImmunitySlugs.has(slug);
    const ordinaryImmunityOwner = ordinaryImmunityOwners.get(slug);
    if (hasAbsoluteImmunity || ordinaryImmunityOwner) {
      if (phase === "absolute_immunity" || phase === "ordinary_immunity") {
        return "Цей персонаж уже має імун.";
      }
      if (phase === "ban") return "Персонажа з імуном не можна банити.";
      if (phase === "pick" && ordinaryImmunityOwner && ordinaryImmunityOwner !== actorUserId) {
        return "Цього персонажа може пікнути лише гравець, який обрав його у звичайний імун.";
      }
    }

    const canSharePick = phase === "pick" && hasAbsoluteImmunity;
    const wasPicked = draft.picks.some(
      (item) => item.character_slug === slug && (!canSharePick || item.actor_user_id === actorUserId)
    );
    const wasBanned = draft.bans.some((item) => item.character_slug === slug);
    return wasPicked || wasBanned ? "Цей персонаж уже забанений або запікнутий." : null;
  }, [absoluteImmunitySlugs, ordinaryImmunityOwners, phase, draft.picks, draft.bans]);
  const indexedBans = useMemo<IndexedDraftSelection[]>(
    () => draft.bans.map((selection, index) => ({ selection, index })),
    [draft.bans]
  );
  const indexedPicks = useMemo<IndexedDraftSelection[]>(
    () => draft.picks.map((selection, index) => ({ selection, index })),
    [draft.picks]
  );
  const hostBanSelections = useMemo(
    () =>
      hostPlayer?.user_id
        ? indexedBans.filter((item) => item.selection.source_user_id === hostPlayer.user_id)
        : [],
    [indexedBans, hostPlayer?.user_id]
  );
  const guestBanSelections = useMemo(
    () =>
      guestPlayer?.user_id
        ? indexedBans.filter((item) => item.selection.source_user_id === guestPlayer.user_id)
        : [],
    [indexedBans, guestPlayer?.user_id]
  );
  const hostPickSelections = useMemo(
    () =>
      hostPlayer?.user_id
        ? indexedPicks.filter((item) => item.selection.source_user_id === hostPlayer.user_id)
        : [],
    [indexedPicks, hostPlayer?.user_id]
  );
  const guestPickSelections = useMemo(
    () =>
      guestPlayer?.user_id
        ? indexedPicks.filter((item) => item.selection.source_user_id === guestPlayer.user_id)
        : [],
    [indexedPicks, guestPlayer?.user_id]
  );

  const dualPickOrderNumbers = useMemo(() => {
    let globalNumber = 1;
    const host: number[] = [];
    const guest: number[] = [];

    dualRosterPickTurns.forEach((step) => {
      for (let count = 0; count < step.count; count += 1) {
        if (step.role === "host") {
          host.push(globalNumber);
        } else {
          guest.push(globalNumber);
        }
        globalNumber += 1;
      }
    });

    return { host, guest };
  }, [dualRosterPickTurns]);

  const nextLocalPickIndex = useMemo(() => {
    if (phase !== "pick" || draftMode !== "dual_roster" || !turnRole) return null;

    if (turnRole === "host") {
      return hostPickSelections.length;
    }

    return guestPickSelections.length;
  }, [phase, draftMode, turnRole, hostPickSelections.length, guestPickSelections.length]);

  const dualPickStepRemaining = useMemo(() => {
    if (!dualPickTurnState) return 0;
    return Math.max(dualPickTurnState.count - (draft.picks.length - dualPickTurnState.stepStart), 0);
  }, [dualPickTurnState, draft.picks.length]);

  const singlePickStepRemaining = useMemo(() => {
    if (!singlePickTurnState) return 0;
    return Math.max(singlePickTurnState.count - (draft.picks.length - singlePickTurnState.stepStart), 0);
  }, [singlePickTurnState, draft.picks.length]);

  const selectedSingleRosterUserId = useMemo(() => {
    if (draftMode !== "single_roster") return null;
    if (draft.target_user_id) return draft.target_user_id;
    return hostPlayer?.user_id ?? null;
  }, [draftMode, draft.target_user_id, hostPlayer?.user_id]);

  const activeSourceUserId = useMemo(() => {
    if (draftMode === "single_roster") {
      return selectedSingleRosterUserId;
    }

    const actor = turnRole === "host" ? hostPlayer : guestPlayer;
    if (!actor) return hostPlayer?.user_id ?? null;
    if (!hasGuest) return actor.user_id;

    if (phase === "ban") {
      return actor.user_id === hostPlayer?.user_id ? guestPlayer?.user_id ?? null : hostPlayer?.user_id ?? null;
    }

    return actor.user_id;
  }, [draftMode, selectedSingleRosterUserId, turnRole, hostPlayer, guestPlayer, hasGuest, phase]);

  const activeSourcePlayer = useMemo(
    () => sortedPlayers.find((player) => player.user_id === activeSourceUserId) ?? null,
    [sortedPlayers, activeSourceUserId]
  );

  const isTargetSelectionLocked = draft.bans.length > 0 || draft.picks.length > 0;
  const isDualDraftStarted =
    draft.immunities.length > 0 || draft.ordinary_immunities.length > 0 || draft.bans.length > 0 || draft.picks.length > 0;

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowTs(Date.now());
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, []);

  const persistDraft = async (nextDraft: DraftState, options?: { resetTurnTimer?: boolean }) => {
    if (!roomCode || !room) return false;
    if (draftWriteInFlightRef.current) return false;

    draftWriteInFlightRef.current = true;
    setSavingDraft(true);
    setMessage("");

    const shouldResetTurnTimer = options?.resetTurnTimer ?? true;
    const payload: DraftState = {
      ...nextDraft,
      turn_started_at: shouldResetTurnTimer ? new Date().toISOString() : nextDraft.turn_started_at,
    };

    const { data, error } = await supabase.rpc("update_room_draft_state_if_current", {
      room_code: roomCode,
      expected_draft_state: room.draft_state,
      next_draft_state: payload,
    });

    draftWriteInFlightRef.current = false;
    setSavingDraft(false);

    if (error) {
      setMessage(formatRoomError(error));
      return false;
    }

    const updatedRoom = (Array.isArray(data) ? data[0] : data) as Room | null;

    if (!updatedRoom?.code) {
      setMessage("Стан драфту вже змінився. Оновлюю кімнату, спробуй ще раз.");
      void syncDraftFromServer();
      return false;
    }

    setRoom(updatedRoom);
    return true;
  };

  const setDraftTargetUser = async (targetUserId: string) => {
    if (draftMode !== "single_roster") return;
    if (isTargetSelectionLocked) {
      setMessage("Після першого бану/піку не можна змінити, кому драфтимо.");
      return;
    }
    if (targetUserId !== hostPlayer?.user_id && targetUserId !== guestPlayer?.user_id) {
      setMessage("Не вдалося вибрати ростер для драфту.");
      return;
    }

    const firstMoverUserId = targetUserId === hostPlayer?.user_id ? guestPlayer?.user_id ?? null : hostPlayer?.user_id ?? null;
    await persistDraft({ ...draft, target_user_id: targetUserId, first_turn_user_id: firstMoverUserId }, { resetTurnTimer: false });
  };

  const setCurrentUserReady = async () => {
    if (!userId || myRole === "observer" || !timerEnabled || !hasGuest) return;
    if (readyUserIds.includes(userId)) return;

    const nextReadyUserIds = Array.from(new Set([...readyUserIds, userId]));
    const shouldStartTimer = participantUserIds.length > 0 && participantUserIds.every((id) => nextReadyUserIds.includes(id));

    await persistDraft(
      {
        ...draft,
        ready_user_ids: nextReadyUserIds,
        turn_started_at: shouldStartTimer ? new Date().toISOString() : draft.turn_started_at,
      },
      { resetTurnTimer: false }
    );
  };

  const setFirstTurnUser = async (nextValue: string) => {
    if (!isHost || draftMode !== "dual_roster") return;
    if (!hostPlayer || !guestPlayer) {
      setMessage("Спочатку дочекайся обох гравців.");
      return;
    }
    if (isDualDraftStarted) {
      setMessage("Після старту драфту не можна змінити, хто ходить першим.");
      return;
    }

    let nextFirstTurnUserId: string = nextValue;
    if (nextValue === "random") {
      nextFirstTurnUserId = Math.random() < 0.5 ? hostPlayer.user_id : guestPlayer.user_id;
    }

    if (nextFirstTurnUserId !== hostPlayer.user_id && nextFirstTurnUserId !== guestPlayer.user_id) {
      setMessage("Не вдалося встановити першого гравця.");
      return;
    }

    await persistDraft({ ...draft, first_turn_user_id: nextFirstTurnUserId }, { resetTurnTimer: false });
    if (nextValue === "random") {
      const pickedName = nextFirstTurnUserId === hostPlayer.user_id ? getDisplayName(hostPlayer) : getDisplayName(guestPlayer);
      setMessage(`Випадково обрано: ${pickedName || "гравець"}.`);
    }
  };

  const trySelectCharacter = async (sourcePlayer: RoomPlayer, character: PlayerCharacter) => {
    if (!room) return;

    if (!hostPlayer || !hasGuest) {
      setMessage("Спочатку дочекайся другого гравця.");
      return;
    }

    if (draftWriteInFlightRef.current || savingDraft) {
      return;
    }

    if (phase === "done") {
      setMessage("Драфт уже завершено.");
      return;
    }

    if (waitingForReady) {
      setMessage("Обидва гравці мають натиснути «ГОТОВИЙ» перед стартом таймера.");
      return;
    }

    if (myRole === "observer") {
      setMessage("Тільки учасники кімнати можуть робити ходи.");
      return;
    }

    if (turnRole && myRole !== turnRole) {
      setMessage("Зараз не ваш хід.");
      return;
    }

    if (!activeSourceUserId) {
      setMessage("Немає доступного ростеру для цього ходу.");
      return;
    }

    if (sourcePlayer.user_id !== activeSourceUserId) {
      if (draftMode === "single_roster") {
        setMessage("Зараз можна обирати тільки з вибраного ростеру.");
      } else if (phase === "absolute_immunity" || phase === "ordinary_immunity") {
        setMessage("Імунітет обирається лише зі свого ростеру.");
      } else if (phase === "ban") {
        setMessage("У режимі «Два ростери» банимо тільки персонажів суперника.");
      } else {
        setMessage("У режимі «Два ростери» пікаємо тільки зі свого ростеру.");
      }
      return;
    }

    const selectionError = getCharacterSelectionError(character.slug, userId);
    if (selectionError) {
      setMessage(selectionError);
      return;
    }

    const selection: DraftSelection = {
      actor_user_id: userId,
      source_user_id: sourcePlayer.user_id,
      character_slug: character.slug,
      character_name: character.name,
      constellation: character.constellation,
      level: character.level,
      image_path: character.imagePath,
    };

    const nextDraft: DraftState =
      phase === "absolute_immunity"
        ? { ...draft, immunities: [...draft.immunities, selection] }
        : phase === "ordinary_immunity"
        ? { ...draft, ordinary_immunities: [...draft.ordinary_immunities, selection] }
        : phase === "ban"
        ? {
            ...draft,
            bans: [...draft.bans, draftMode === "dual_roster" && banStage ? { ...selection, ban_stage: banStage } : selection],
          }
        : { ...draft, picks: [...draft.picks, selection].slice(0, pickLimit) };

    await persistDraft(nextDraft);
  };

  const removeSelectionAt = async (type: SelectionType, index: number) => {
    if (!isHost) {
      setMessage("Скасувати вибір може лише хост.");
      return;
    }

    const selectionKey = {
      absolute_immunity: "immunities",
      ordinary_immunity: "ordinary_immunities",
      ban: "bans",
      pick: "picks",
    } as const;
    const key = selectionKey[type];

    await persistDraft({ ...draft, [key]: draft[key].filter((_, itemIndex) => itemIndex !== index) });
  };

  const resetDraftSelections = async () => {
    if (!isHost) {
      setMessage("Скинути драфт може лише гравець 1.");
      return;
    }

    const saved = await persistDraft(
      {
        ...draft,
        first_turn_user_id: draft.first_turn_user_id ?? firstTurnUserId,
        ready_user_ids: [],
        ordinary_immunities: [],
        immunities: [],
        bans: [],
        picks: [],
      },
      { resetTurnTimer: true }
    );
    if (saved) setMessage("Імуни/бани/піки скинуто.");
  };

  const loadRoom = async ({ joinIfAvailable = false }: { joinIfAvailable?: boolean } = {}) => {
    setLoading(true);
    setMessage("");

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      setMessage("Увійди в акаунт, щоб переглядати кімнату.");
      setRoom(null);
      setPlayers([]);
      setPlayerCharacters({});
      setLoading(false);
      return;
    }

    setUserId(user.id);

    const { data: roomData, error: roomError } = await supabase
      .from("rooms")
      .select("code, host_user_id, status, ban_count, pick_count, immunity_count, turn_timer_seconds, draft_mode, draft_state, created_at")
      .eq("code", roomCode)
      .maybeSingle();

    if (roomError) {
      setMessage(formatRoomError(roomError));
      setRoom(null);
      setPlayers([]);
      setPlayerCharacters({});
      setLoading(false);
      return;
    }

    if (!roomData) {
      setMessage("Кімнату не знайдено.");
      setRoom(null);
      setPlayers([]);
      setPlayerCharacters({});
      setLoading(false);
      return;
    }

    setRoom(roomData);

    const { data: roomPlayers, error: playersError } = await supabase
      .from("room_players")
      .select("user_id, display_name, role, created_at")
      .eq("room_code", roomCode)
      .order("created_at", { ascending: true });

    if (playersError) {
      setMessage(formatRoomError(playersError));
      setPlayers([]);
      setPlayerCharacters({});
      setLoading(false);
      return;
    }

    let playersList = roomPlayers ?? [];
    if (joinIfAvailable && !playersList.some((player) => player.user_id === user.id)) {
      if (playersList.length >= 2) {
        setMessage("У кімнаті вже два гравці. Ви переглядаєте драфт як глядач.");
      } else {
        const { error: joinError } = await supabase.from("room_players").upsert(
          {
            room_code: roomCode,
            user_id: user.id,
            role: user.id === roomData.host_user_id ? "host" : "guest",
            display_name: user.user_metadata?.nickname ?? user.user_metadata?.display_name ?? user.id.slice(0, 8),
          },
          { onConflict: "room_code,user_id", ignoreDuplicates: true }
        );
        if (joinError) {
          setMessage(`Не вдалося приєднатися до кімнати: ${formatRoomError(joinError)}`);
        } else {
          const { data: joinedPlayers, error: joinedPlayersError } = await supabase.from("room_players")
            .select("user_id, display_name, role, created_at")
            .eq("room_code", roomCode).order("created_at", { ascending: true });
          if (joinedPlayersError) {
            setMessage(formatRoomError(joinedPlayersError));
          } else {
            playersList = joinedPlayers ?? [];
            if (!playersList.some((player) => player.user_id === user.id)) {
              setMessage("Не вдалося підтвердити приєднання до кімнати. Спробуйте зайти через код кімнати.");
            }
          }
        }
      }
    }
    const ids = playersList.map((player) => player.user_id);
    let profileById = new Map<string, string>();

    if (ids.length > 0) {
      const { data: profileRows } = await supabase.from("profiles").select("id, nickname").in("id", ids);
      profileById = new Map((profileRows ?? []).map((row: Profile) => [row.id, row.nickname]));
    }

    setPlayers(
      playersList.map((player) => ({
        ...player,
        display_name: profileById.get(player.user_id) ?? player.display_name,
      }))
    );

    if (ids.length > 0) {
      const { data: userChars } = await supabase
        .from("user_characters")
        .select("user_id, character_slug, constellation, level")
        .in("user_id", ids);

      const allSlugs = Array.from(new Set((userChars ?? []).map((item: UserCharacter) => item.character_slug)));
      let characterBySlug = new Map<string, CharacterName>();

      if (allSlugs.length > 0) {
        const { data: chars } = await supabase.from("characters").select("slug, name, element, rarity, image_path").in("slug", allSlugs);
        characterBySlug = new Map((chars ?? []).map((item: CharacterName) => [item.slug, item]));
      }

      const byUser: Record<string, PlayerCharacter[]> = {};
      for (const item of (userChars ?? []) as UserCharacter[]) {
        if (!byUser[item.user_id]) {
          byUser[item.user_id] = [];
        }

        const characterData = characterBySlug.get(item.character_slug);
        byUser[item.user_id].push({
          slug: item.character_slug,
          name: characterData?.name ?? item.character_slug,
          element: characterData?.element ?? null,
          rarity: characterData?.rarity ?? null,
          constellation: Number(item.constellation ?? 0),
          level: Number(item.level ?? 10),
          imagePath: characterData?.image_path ?? null,
        });
      }

      for (const currentUserId of Object.keys(byUser)) {
        byUser[currentUserId].sort((a, b) => a.name.localeCompare(b.name));
      }

      setPlayerCharacters(byUser);
    } else {
      setPlayerCharacters({});
    }

    setLoading(false);
    loadedParticipantsRef.current = `${roomCode}:${[...ids].sort().join(",")}`;
  };

  const syncParticipantsFromServer = async () => {
    if (!roomCode || loadedParticipantsRef.current === null || participantsSyncInFlightRef.current) return;
    participantsSyncInFlightRef.current = true;
    try {
      const { data, error } = await supabase.from("room_players").select("user_id").eq("room_code", roomCode);
      if (error || !data) return;
      const participantKey = `${roomCode}:${data.map((player) => player.user_id).sort().join(",")}`;
      if (participantKey !== loadedParticipantsRef.current) {
        // Reload names and rosters along with membership, including after missed realtime events.
        await loadRoom();
      }
    } finally {
      participantsSyncInFlightRef.current = false;
    }
  };

  const syncDraftFromServer = async () => {
    if (!roomCode) return;

    const { data, error } = await supabase
      .from("rooms")
      .select("status, draft_mode, draft_state, ban_count, pick_count, immunity_count")
      .eq("code", roomCode)
      .maybeSingle();

    if (error || !data) {
      return;
    }

    setRoom((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        status: data.status ?? prev.status,
        draft_mode: (data.draft_mode as DraftMode | null) ?? prev.draft_mode,
        ban_count: data.ban_count ?? prev.ban_count,
        immunity_count: data.immunity_count ?? prev.immunity_count,
        draft_state: data.draft_state ?? prev.draft_state,
      };
    });

  };

  useEffect(() => {
    if (!roomCode) return;
    loadedParticipantsRef.current = null;
    void loadRoom({ joinIfAvailable: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomCode]);

  useEffect(() => {
    if (!roomCode) return;

    const timer = window.setInterval(() => {
      void syncDraftFromServer();
      void syncParticipantsFromServer();
    }, 2000);

    return () => {
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomCode]);

  useEffect(() => {
    if (!roomCode) return;

    const channel: RealtimeChannel = supabase
      .channel(`room-draft-${roomCode}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "rooms", filter: `code=eq.${roomCode}` },
        (payload) => {
          const row = payload.new as Partial<Room>;

          setRoom((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              draft_state: row.draft_state ?? prev.draft_state,
              draft_mode: row.draft_mode ?? prev.draft_mode,
              ban_count: row.ban_count ?? prev.ban_count,
              immunity_count: row.immunity_count ?? prev.immunity_count,
              status: row.status ?? prev.status,
            };
          });
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "room_players", filter: `room_code=eq.${roomCode}` },
        () => { void syncParticipantsFromServer(); }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
    // Membership refresh compares IDs through refs; the subscription follows the room.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomCode]);

  const leaveRoom = async () => {
    if (!userId || !roomCode) return;

    const { error } = await supabase.from("room_players").delete().eq("room_code", roomCode).eq("user_id", userId);
    if (error) {
      setMessage(formatRoomError(error));
      return;
    }

    router.push("/room");
  };

  const copyCode = async () => {
    if (!roomCode) return;
    await navigator.clipboard.writeText(roomCode);
    setMessage("Код скопійовано.");
  };

  const currentStepText = useMemo(() => {
    if (!hostPlayer || !hasGuest) return "Очікуємо другого гравця";
    if (waitingForReady) return "Очікуємо готовність";
    if (phase === "done") return "Драфт завершено";
    if (!turnRole) return "Очікування гравців";

    const actorName =
      turnRole === "host" ? getDisplayName(hostPlayer) || "Гравець 1" : getDisplayName(guestPlayer) || "Гравець 2";

    if (phase === "absolute_immunity") return `${actorName} обирає абсолютний імун`;
    if (phase === "ordinary_immunity") return `${actorName} обирає звичайний імун`;
    if (phase === "ban" && banStage === "mid_draft") return `${actorName} банить після піку №${MID_DRAFT_BAN_AFTER_PICK}`;

    const remainingPicksThisTurn =
      draftMode === "dual_roster" ? dualPickStepRemaining : draftMode === "single_roster" ? singlePickStepRemaining : 0;
    const repeatHint = phase === "pick" && remainingPicksThisTurn > 1 ? " (два рази)" : "";

    return `${actorName} ходить${repeatHint}`;
  }, [
    hasGuest,
    waitingForReady,
    phase,
    banStage,
    turnRole,
    hostPlayer,
    guestPlayer,
    draftMode,
    dualPickStepRemaining,
    singlePickStepRemaining,
  ]);

  const turnSecondsForCurrentPhase = useMemo(() => {
    const configured = room?.turn_timer_seconds ?? 0;
    if (!hasGuest || !configured || configured <= 0 || phase === "done" || waitingForReady) return 0;
    if (phase !== "pick") return 120;
    return Math.min(Math.max(configured, 120), 240);
  }, [hasGuest, room?.turn_timer_seconds, phase, waitingForReady]);

  const turnTimerRemaining = useMemo(() => {
    const turnSeconds = turnSecondsForCurrentPhase;
    if (!hasGuest || !turnSeconds || turnSeconds <= 0 || phase === "done" || waitingForReady) return null;

    const startTs = draft.turn_started_at ? Date.parse(draft.turn_started_at) : NaN;

    if (!Number.isFinite(startTs)) {
      return turnSeconds;
    }

    const elapsed = Math.floor((nowTs - startTs) / 1000);
    return Math.max(turnSeconds - elapsed, 0);
  }, [hasGuest, turnSecondsForCurrentPhase, draft.turn_started_at, phase, nowTs, waitingForReady]);

  const turnTimerText = useMemo(() => {
    if (!hostPlayer || !hasGuest) return "Очікуємо другого гравця";
    if (waitingForReady) return "Очікуємо готовність";
    if (turnTimerRemaining === null) return "Без таймера";
    const mins = Math.floor(turnTimerRemaining / 60);
    const secs = turnTimerRemaining % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }, [hostPlayer, hasGuest, turnTimerRemaining, waitingForReady]);

  const currentTurnKey = useMemo(
    () =>
      `${phase}:${draft.first_turn_user_id ?? "none"}:${draft.immunities.length}:${draft.ordinary_immunities.length}:${draft.bans.length}:${draft.picks.length}:${turnRole ?? "none"}:${draft.turn_started_at ?? "none"}`,
    [phase, draft.first_turn_user_id, draft.immunities.length, draft.ordinary_immunities.length, draft.bans.length, draft.picks.length, turnRole, draft.turn_started_at]
  );

  useEffect(() => {
    autoTurnLockRef.current = "";
  }, [currentTurnKey]);

  useEffect(() => {
    if (turnSecondsForCurrentPhase <= 0) return;
    if (turnTimerRemaining === null || turnTimerRemaining > 0) return;
    if (phase === "done" || savingDraft || waitingForReady) return;
    if (!turnRole || myRole !== turnRole) return;
    if (!activeSourcePlayer) return;
    if (autoTurnLockRef.current === currentTurnKey) return;

    const available = (playerCharacters[activeSourcePlayer.user_id] ?? []).filter(
      (character) => !getCharacterSelectionError(character.slug, userId)
    );

    if (available.length === 0) {
      autoTurnLockRef.current = currentTurnKey;
      return;
    }

    const randomIndex = Math.floor(Math.random() * available.length);
    const randomCharacter = available[randomIndex];
    autoTurnLockRef.current = currentTurnKey;

    void trySelectCharacter(activeSourcePlayer, randomCharacter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    turnSecondsForCurrentPhase,
    turnTimerRemaining,
    phase,
    savingDraft,
    turnRole,
    myRole,
    waitingForReady,
    getCharacterSelectionError,
    activeSourcePlayer,
    playerCharacters,
    userId,
    currentTurnKey,
  ]);

  const renderRosterFilters = (playerId: string, compact = false) => {
    const filters = getRosterFilters(playerId);
    const hasFilters =
      filters.search.trim().length > 0 || filters.element !== "all" || filters.rarity !== "all" || filters.sort !== DEFAULT_SORT;

    return (
      <ResponsiveFilters
        active={hasFilters}
        className={compact ? "lg:grid-cols-[minmax(72px,1fr)_86px_76px_58px_36px]" : "lg:grid-cols-[minmax(120px,1fr)_112px_116px_78px_36px]"}
        search={(
        <input
          type="text"
          value={filters.search}
          onChange={(event) => updateRosterFilters(playerId, { search: event.target.value })}
          placeholder="Пошук"
          aria-label="Пошук персонажа за іменем"
          className={`h-11 px-3 text-sm lg:h-9 lg:text-xs min-w-0 rounded-lg border border-white/10 bg-white/10 text-white outline-none placeholder:text-white/35`}
        />
        )}
      >
        <div className="relative min-w-0">
          <span
            className={`pointer-events-none absolute inset-y-0 left-2 flex items-center truncate text-white ${
              compact ? "max-w-[68px] text-[11px]" : "max-w-[94px] text-xs"
            }`}
          >
            Сортування
          </span>
          <select
            value={filters.sort}
            onChange={(event) => updateRosterFilters(playerId, { sort: event.target.value as SortOption })}
            aria-label="Сортування ростеру"
            title="Сортування ростеру"
            className={`h-11 px-2 text-sm lg:h-9 lg:text-xs w-full min-w-0 rounded-lg border border-white/10 bg-white/10 text-transparent outline-none`}
          >
            {SORT_OPTIONS.map((option) => (
              <option className="bg-slate-900 text-white" key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <select
          value={filters.element}
          onChange={(event) => updateRosterFilters(playerId, { element: event.target.value })}
          aria-label="Фільтр за елементом"
          className={`h-11 px-2 text-sm lg:h-9 lg:text-xs min-w-0 rounded-lg border border-white/10 bg-white/10 text-white outline-none`}
        >
          <option className="bg-slate-900 text-white" value="all">
            Елемент
          </option>
          {ELEMENTS.map((element) => (
            <option className="bg-slate-900 text-white" key={element} value={element}>
              {element}
            </option>
          ))}
        </select>
        <select
          value={filters.rarity}
          onChange={(event) => updateRosterFilters(playerId, { rarity: event.target.value })}
          aria-label="Фільтр за рідкістю"
          className={`h-11 px-2 text-sm lg:h-9 lg:text-xs min-w-0 rounded-lg border border-white/10 bg-white/10 text-white outline-none`}
        >
          <option className="bg-slate-900 text-white" value="all">
            ★
          </option>
          {RARITIES.map((rarity) => (
            <option className="bg-slate-900 text-white" key={rarity} value={rarity}>
              {rarity}★
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => clearRosterFilters(playerId)}
          disabled={!hasFilters}
          title="Скинути фільтри"
          aria-label="Скинути фільтри ростеру"
          className={`h-11 min-w-11 lg:h-9 lg:min-w-9 rounded-lg border border-white/15 bg-white/10 text-base font-semibold text-white/80 transition hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-40`}
        >
          ↺
        </button>
      </ResponsiveFilters>
    );
  };

  const renderPlayerPanel = (player: RoomPlayer | null, label: string, showRoster: boolean) => {
    if (!player) {
      return (
        <div className="rounded-2xl border border-dashed border-white/20 bg-white/[0.03] p-4">
          <p className="text-xs uppercase tracking-[0.14em] text-white/45">{label}</p>
          <p className="mt-3 text-sm text-white/60">Очікуємо гравця...</p>
        </div>
      );
    }

    const self = player.user_id === userId;
    const isActiveSource = phase !== "done" && !waitingForReady && player.user_id === activeSourceUserId;
    const displayName = self ? "Ти" : getDisplayName(player);
    const ownedCharacters = showRoster ? playerCharacters[player.user_id] ?? [] : [];
    const filteredCharacters = filterRosterCharacters(ownedCharacters, getRosterFilters(player.user_id));

    return (
      <div
        className={`rounded-2xl border bg-gradient-to-b from-slate-900/90 to-[#11192d]/80 p-4 shadow-[0_10px_35px_rgba(2,8,23,0.45)] ${
          isActiveSource ? "border-emerald-300/45 shadow-[0_0_0_1px_rgba(110,231,183,0.35),0_16px_45px_rgba(16,185,129,0.2)]" : "border-white/10"
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="mt-1 text-lg font-semibold">{displayName}</p>
          </div>
        </div>

        {!showRoster ? (
          <div className="mt-4 rounded-xl border border-white/10 bg-black/20 px-3 py-4 text-center text-xs text-white/60">
            Обери ростер для драфту в центрі.
          </div>
        ) : (
          <div className="mt-4">
            {renderRosterFilters(player.user_id)}
            <div className="mt-2 text-[10px] text-white/45">
              Показано: {filteredCharacters.length}/{ownedCharacters.length}
            </div>
          <div className="mt-2 flex flex-wrap gap-1">
            {ownedCharacters.length === 0 ? (
              <div className="w-full rounded-xl border border-white/10 bg-black/20 px-3 py-4 text-center text-xs text-white/55">
                Список персонажів порожній
              </div>
            ) : filteredCharacters.length === 0 ? (
              <div className="w-full rounded-xl border border-white/10 bg-black/20 px-3 py-4 text-center text-xs text-white/55">
                Нічого не знайдено
              </div>
            ) : (
              filteredCharacters.map((item) => {
                const isDisabled =
                  !hostPlayer ||
                  !hasGuest ||
                  waitingForReady ||
                  savingDraft ||
                  phase === "done" ||
                  Boolean(getCharacterSelectionError(item.slug, userId));
                return (
                  <button
                    type="button"
                    key={`${player.user_id}-${item.slug}`}
                    onClick={() => void trySelectCharacter(player, item)}
                    disabled={isDisabled}
                    className={`w-[96px] shrink-0 overflow-hidden rounded-xl border bg-black/20 text-left transition ${
                      isDisabled
                        ? "cursor-not-allowed border-white/5 opacity-45 grayscale"
                        : "border-white/10 hover:border-violet-300/40 hover:bg-black/30"
                    }`}
                  >
                    {item.imagePath ? (
                      <Image
                        src={getCharacterImageUrl(item.imagePath)}
                        alt={item.name}
                        width={96}
                        height={76}
                        className="h-[76px] w-full object-cover"
                        unoptimized
                      />
                    ) : (
                      <div className="flex h-[76px] w-full items-center justify-center bg-white/5 text-[11px] text-white/45">
                        Без зображення
                      </div>
                    )}
                    <div className="px-1.5 py-1">
                      <p className="truncate text-[10px] font-medium text-white/90">{item.name}</p>
                      <p className="text-[9px] text-white/55">C{item.constellation} · L{item.level}</p>
                    </div>
                  </button>
                );
              })
            )}
          </div>
          </div>
        )}
      </div>
    );
  };

  const renderSlot = (
    selection: DraftSelection | undefined,
    fallbackLabel: string,
    type: SelectionType,
    index: number,
    compact = false,
    pickOrderNumber?: number,
    highlightActive = false
  ) => {
    const isImmunity = type === "absolute_immunity" || type === "ordinary_immunity";
    const slotHeightClass = compact ? "h-[84px] sm:h-[102px]" : "h-[104px] sm:h-[124px]";
    const slotWidthClass = compact ? "w-[74px] sm:w-[96px]" : "w-[82px] sm:w-[122px]";
    const selectedImageHeightClass = compact ? "h-[48px] sm:h-[62px]" : "h-[62px] sm:h-[82px]";
    const selectedFooterClass = compact ? "h-9 text-[9px]" : "h-10 text-[10px]";

    if (!selection) {
      const emptySlotTone =
        type === "absolute_immunity"
          ? highlightActive
            ? "border-yellow-200/90 bg-yellow-400/25 text-yellow-50 ring-1 ring-yellow-200/60"
            : "border-yellow-300/35 bg-yellow-500/12 text-yellow-100"
        : type === "ordinary_immunity"
          ? highlightActive
            ? "border-cyan-200/90 bg-cyan-400/25 text-cyan-50 ring-1 ring-cyan-200/60"
            : "border-cyan-300/35 bg-cyan-500/12 text-cyan-100"
        : highlightActive
          ? "border-emerald-200/90 bg-emerald-400/18 text-emerald-50 shadow-[0_0_0_1px_rgba(110,231,183,0.6),0_0_24px_rgba(16,185,129,0.26)]"
        : type === "ban"
          ? "border-red-300/35 bg-red-500/12 text-red-100"
          : "border-white/10 bg-black/20 text-white/75";
      return (
        <div
          className={`flex ${slotWidthClass} ${slotHeightClass} items-center justify-center rounded-xl border px-1 text-center text-[11px] leading-tight sm:text-xs ${emptySlotTone}`}
        >
          <span className="opacity-90">{fallbackLabel}</span>
        </div>
      );
    }

    return (
      <button
        type="button"
        title={isImmunity ? selection.character_name : undefined}
        onClick={() => void removeSelectionAt(type, index)}
        className={`group ${slotWidthClass} overflow-hidden rounded-xl border text-center text-xs transition ${
          highlightActive
            ? "border-emerald-200/90 bg-emerald-400/22 text-emerald-50 shadow-[0_0_0_1px_rgba(110,231,183,0.6),0_0_24px_rgba(16,185,129,0.26)] hover:bg-emerald-400/30"
          : type === "ban"
            ? "border-red-200/45 bg-red-500/20 text-red-50 hover:bg-red-500/30"
            : type === "absolute_immunity"
            ? "border-yellow-200/75 bg-yellow-400/25 text-yellow-50 hover:bg-yellow-400/40"
            : "border-cyan-200/45 bg-cyan-500/22 text-cyan-50 hover:bg-cyan-500/32"
        }`}
      >
        <div className={`flex ${slotHeightClass} flex-col`}>
          <div className={`${selectedImageHeightClass} w-full overflow-hidden`}>
            {selection.image_path ? (
              <Image
                src={getCharacterImageUrl(selection.image_path)}
                alt={selection.character_name}
                width={122}
                height={96}
                className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.02]"
                unoptimized
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-black/30 text-[10px] text-white/70">?</div>
            )}
          </div>
          <div
            className={`flex ${selectedFooterClass} flex-col items-center justify-center border-t border-white/15 bg-black/65 px-1 text-center font-semibold leading-tight tracking-wide`}
          >
            <span>{pickOrderNumber ? `#${pickOrderNumber} · ` : ""}C{selection.constellation} · L{selection.level}</span>
            <span className="mt-0.5 max-w-full truncate text-[8px] font-medium tracking-normal text-white/70 sm:text-[9px]">
              {isImmunity ? selection.character_name : `Обрав(-ла): ${getSelectionActorName(selection)}`}
            </span>
          </div>
        </div>
      </button>
    );
  };

  const renderDualRosterQuarter = (player: RoomPlayer | null, rosterLabel: string) => {
    const isActiveSource = player && phase !== "done" && !waitingForReady && player.user_id === activeSourceUserId;

    if (!player) {
      return (
        <div className="rounded-xl border border-white/10 bg-black/25 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xl font-light text-white/55">&nbsp;</span>
            <span className="text-[11px] uppercase tracking-[0.14em] text-white/45">{rosterLabel}</span>
          </div>
          <div className="mt-3 rounded-xl border border-dashed border-white/15 bg-black/20 px-3 py-8 text-center text-sm text-white/55">
            Очікуємо гравця...
          </div>
        </div>
      );
    }

    const displayName = getDisplayName(player) || "Гравець";
    const ownedCharacters = playerCharacters[player.user_id] ?? [];
    const filteredCharacters = filterRosterCharacters(ownedCharacters, getRosterFilters(player.user_id));

    return (
      <div
        className={`rounded-xl border bg-gradient-to-b from-slate-900/90 to-[#11192d]/75 p-3 ${
          isActiveSource
            ? "border-emerald-300/45 shadow-[0_0_0_1px_rgba(110,231,183,0.35),0_14px_35px_rgba(16,185,129,0.22)]"
            : "border-white/10"
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-base font-semibold text-white/90">{displayName}</p>
          </div>
          <span className="text-[11px] uppercase tracking-[0.14em] text-white/45">{rosterLabel}</span>
        </div>

        <div className="mt-3">
          {renderRosterFilters(player.user_id, true)}
          <div className="mt-2 text-[10px] text-white/45">
            Показано: {filteredCharacters.length}/{ownedCharacters.length}
          </div>
        </div>

        <div className="mt-2 flex flex-wrap gap-1">
          {ownedCharacters.length === 0 ? (
            <div className="col-span-full rounded-xl border border-white/10 bg-black/20 px-3 py-4 text-center text-xs text-white/55">
              Список персонажів порожній
            </div>
          ) : filteredCharacters.length === 0 ? (
            <div className="w-full rounded-xl border border-white/10 bg-black/20 px-3 py-4 text-center text-xs text-white/55">
              Нічого не знайдено
            </div>
          ) : (
            filteredCharacters.map((item) => {
              const selectionError = getCharacterSelectionError(item.slug, player.user_id);
              const isDisabled =
                !hostPlayer ||
                !hasGuest ||
                waitingForReady ||
                savingDraft ||
                phase === "done" ||
                Boolean(selectionError);
              return (
                <button
                  type="button"
                  key={`${player.user_id}-${item.slug}`}
                  onClick={() => void trySelectCharacter(player, item)}
                  disabled={isDisabled}
                  title={selectionError ?? undefined}
                  className={`w-[96px] shrink-0 overflow-hidden rounded-xl border bg-black/25 text-left transition ${
                    isDisabled
                      ? "cursor-not-allowed border-white/5 opacity-45 grayscale"
                      : "border-white/10 hover:border-violet-300/40 hover:bg-black/35"
                  }`}
                >
                  {item.imagePath ? (
                    <Image
                      src={getCharacterImageUrl(item.imagePath)}
                      alt={item.name}
                      width={96}
                      height={76}
                      className="h-[76px] w-full object-cover"
                      unoptimized
                    />
                  ) : (
                    <div className="flex h-[76px] w-full items-center justify-center bg-white/5 text-[10px] text-white/45">
                      Без фото
                    </div>
                  )}
                  <div className="px-1.5 py-1">
                    <p className="truncate text-[10px] font-medium text-white/90">{item.name}</p>
                    <p className="text-[9px] text-white/55">C{item.constellation} · L{item.level}</p>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    );
  };

  const renderImmunitySlots = (type: ImmunityPhase, role: TurnRole) => {
    const isAbsolute = type === "absolute_immunity";
    const selections = isAbsolute ? draft.immunities : draft.ordinary_immunities;
    const limit = isAbsolute ? absoluteImmunityCount : ordinaryImmunityCount;
    const slots = selections
      .map((selection, index) => ({ selection, index }))
      .filter(({ selection }) => (selection.actor_user_id === hostPlayer?.user_id) === (role === "host"));
    const isActive = phase === type && !waitingForReady && turnRole === role;

    const label = isAbsolute ? "Абсолютний імун" : "Звичайний імун";

    return Array.from({ length: Math.max(limit, slots.length) }, (_, slotIndex) => {
      const item = slots[slotIndex];
      return (
        <div key={`${type}-${slotIndex}`}>
          {renderSlot(item?.selection, label, type, item?.index ?? -1, true, undefined, isActive && slotIndex === slots.length)}
        </div>
      );
    });
  };

  const renderDualSelectionQuarter = (
    title: string,
    banSlots: IndexedDraftSelection[],
    pickSlots: IndexedDraftSelection[],
    pickSlotCount: number,
    pickOrderNumbers: number[],
    keyPrefix: TurnRole
  ) => {
    const isActorQuarter = turnRole === keyPrefix;
    const isBanTargetQuarter =
      phase === "ban" &&
      !waitingForReady &&
      turnRole &&
      ((turnRole === "host" && keyPrefix === "guest") || (turnRole === "guest" && keyPrefix === "host"));
    const openingBanSlots = banSlots.filter(({ selection }) => selection.ban_stage !== "mid_draft");
    const midDraftBanSlot = banSlots.find(({ selection }) => selection.ban_stage === "mid_draft");
    const activeBanSlotIndex = isBanTargetQuarter && banStage === "opening" ? openingBanSlots.length : -1;
    const activePickStart = phase === "pick" && !waitingForReady && isActorQuarter && nextLocalPickIndex !== null ? nextLocalPickIndex : -1;
    const activePickEnd = activePickStart >= 0 ? activePickStart + Math.max(dualPickStepRemaining, 1) : -1;
    const firstHalfSlotCount = pickOrderNumbers.filter((number) => number <= MID_DRAFT_BAN_AFTER_PICK).length;

    const renderPickSlots = (start: number, end: number) => (
      <div className="mt-1 overflow-x-auto">
        <div className="mx-auto grid w-max grid-cols-2 gap-1 sm:grid-cols-4">
          {Array.from({ length: end - start }, (_, index) => {
            const slotIndex = start + index;
            const item = pickSlots[slotIndex];
            const pickOrderNumber = pickOrderNumbers[slotIndex];

            return (
              <div key={slotIndex}>
                {renderSlot(
                  item?.selection,
                  pickOrderNumber ? `PICK #${pickOrderNumber}` : `PICK ${slotIndex + 1}`,
                  "pick",
                  item?.index ?? -1,
                  true,
                  pickOrderNumber,
                  slotIndex >= activePickStart && slotIndex < activePickEnd
                )}
              </div>
            );
          })}
        </div>
      </div>
    );

    return (
      <section aria-labelledby={`draft-${keyPrefix}-heading`} className="min-w-0 rounded-xl border border-white/10 bg-black/25 p-3">
        <h2 id={`draft-${keyPrefix}-heading`} className="text-sm font-semibold text-white/85">{title}</h2>
        <h3 className="mt-2 text-[11px] uppercase tracking-[0.12em] text-white/55">Імуни</h3>
        <div className="mt-1 flex flex-wrap justify-center gap-1">
          {renderImmunitySlots("absolute_immunity", keyPrefix)}
          {ordinaryImmunityCount > 0 && renderImmunitySlots("ordinary_immunity", keyPrefix)}
        </div>
        {banPerPlayer > 1 && (
          <div className="mt-3">
            <h3 className="text-[11px] uppercase tracking-[0.12em] text-white/55">Бани</h3>
            <div className="mt-1 flex flex-wrap justify-center gap-1">
              {Array.from({ length: banPerPlayer - 1 }, (_, slotIndex) => {
                const item = openingBanSlots[slotIndex];
                return (
                  <div key={slotIndex}>
                    {renderSlot(item?.selection, `BAN ${slotIndex + 1}`, "ban", item?.index ?? -1, true, undefined, slotIndex === activeBanSlotIndex)}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        <h3 className="mt-3 text-[11px] uppercase tracking-[0.12em] text-white/55">Піки</h3>
        {renderPickSlots(0, firstHalfSlotCount)}
        <h3 className="mt-3 text-[11px] uppercase tracking-[0.12em] text-white/55">Бан після піку №{MID_DRAFT_BAN_AFTER_PICK}</h3>
        <div className="my-1 flex justify-center">
          {renderSlot(
            midDraftBanSlot?.selection,
            `BAN ${banPerPlayer}`,
            "ban",
            midDraftBanSlot?.index ?? -1,
            true,
            undefined,
            Boolean(isBanTargetQuarter && banStage === "mid_draft")
          )}
        </div>
        {renderPickSlots(firstHalfSlotCount, pickSlotCount)}
      </section>
    );
  };

  return (
    <main className="min-h-screen overflow-x-clip px-4 py-8 text-white sm:px-6 xl:px-10">
      <section className="mx-auto w-full max-w-[1800px] rounded-3xl border border-white/10 bg-white/[0.04] p-3 shadow-[0_24px_90px_rgba(3,7,18,0.55)] backdrop-blur md:p-7 xl:p-8">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] xl:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1fr)] xl:items-start">
          <div>
            <p className="text-sm uppercase tracking-[0.22em] text-violet-200/80">Кімната</p>
            <div className="mt-3 flex items-center gap-2">
              <h1 className="text-2xl font-bold md:text-3xl">Код: {roomCode || "—"}</h1>
              <button
                type="button"
                onClick={copyCode}
                aria-label="Скопіювати код"
                title="Скопіювати код"
                className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/10 hover:bg-white/15 xl:size-8"
              >
                <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="9" y="9" width="12" height="12" rx="2" />
                  <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
                </svg>
              </button>
            </div>
          </div>

          {!loading && room && (
            <div className="hidden min-w-0 px-1 py-2 text-center xl:block">
              <p className="text-xs uppercase tracking-[0.22em] text-cyan-100/65">Поточний крок</p>
              <p className="mt-1 break-words text-2xl font-medium leading-tight text-white xl:text-3xl">{currentStepText}</p>
            </div>
          )}

          <div className="row-start-1 flex flex-col items-end gap-3 justify-self-end sm:col-start-2 xl:col-start-3">
            <Link href="/" className="inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-xl border border-white/15 bg-white/10 px-4 py-2 text-sm hover:bg-white/15 xl:min-h-8 xl:px-3 xl:py-1 xl:text-xs">
              На головну
            </Link>
            {!loading && room && (
              <div className="hidden max-w-48 text-right text-xs font-medium uppercase tracking-[0.16em] text-white/55 xl:block">
                {turnTimerText}
              </div>
            )}
          </div>
        </div>

        {!loading && room && (
          <div className="sticky top-0 z-40 -mx-1 mt-4 rounded-2xl border border-white/15 bg-[#10182b]/95 p-3 shadow-lg backdrop-blur-md xl:hidden">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[10px] uppercase tracking-widest text-cyan-100/60">Поточний крок</p>
                <p className="break-words text-base font-semibold leading-snug">{currentStepText}</p>
              </div>
              <p className="max-w-[40%] shrink-0 text-right text-xs font-medium text-cyan-100/80">{turnTimerText}</p>
            </div>
            {timerEnabled && hasGuest && !bothPlayersReady && myRole !== "observer" && (
              <button type="button" onClick={() => void setCurrentUserReady()} disabled={savingDraft || isCurrentUserReady} className="mt-3 min-h-11 xl:min-h-8 w-full rounded-xl border border-emerald-200/50 bg-emerald-500/25 px-4 text-sm font-semibold text-emerald-50 disabled:opacity-50">
                {isCurrentUserReady ? "Ти готовий" : "ГОТОВИЙ"} · {readyUserIds.length}/2
              </button>
            )}
            <div role="tablist" aria-label="Розділи драфту" className="mt-3 grid grid-cols-2 gap-2">
              {([
                { value: "characters", label: "Персонажі" },
                { value: "selections", label: draftMode === "dual_roster" ? "Драфт" : "Піки й бани" },
              ] as const).map((tab) => (
                <button
                  key={tab.value}
                  id={`draft-${tab.value}-tab`}
                  type="button"
                  role="tab"
                  aria-selected={mobileDraftView === tab.value}
                  aria-controls={`draft-${tab.value}-panel`}
                  tabIndex={mobileDraftView === tab.value ? 0 : -1}
                  onClick={() => setMobileDraftView(tab.value)}
                  onKeyDown={(event) => {
                    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                    event.preventDefault();
                    const next = event.key === "Home" ? "characters" : event.key === "End" ? "selections" : tab.value === "characters" ? "selections" : "characters";
                    setMobileDraftView(next);
                    document.getElementById(`draft-${next}-tab`)?.focus();
                  }}
                  className={`min-h-11 xl:min-h-8 rounded-xl border px-2 text-sm font-semibold transition ${mobileDraftView === tab.value ? "border-violet-200/50 bg-violet-400/25 text-white" : "border-white/10 bg-white/5 text-white/65 hover:bg-white/10"}`}
                >{tab.label}</button>
              ))}
            </div>
          </div>
        )}

        {message && <div role="status" className="my-4 rounded-2xl border border-white/10 bg-white/5 p-3 text-sm text-white/85">{message}</div>}

        {!loading && room && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {timerEnabled && hasGuest && !bothPlayersReady && myRole !== "observer" && (
                <button
                  type="button"
                  onClick={() => void setCurrentUserReady()}
                  disabled={savingDraft || isCurrentUserReady}
                  className="hidden min-h-11 xl:min-h-8 xl:inline-flex xl:items-center rounded-lg border border-emerald-200/60 bg-emerald-500/35 px-3 py-2 text-sm xl:px-2.5 xl:py-1 xl:text-xs font-semibold text-emerald-50 hover:bg-emerald-500/45 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isCurrentUserReady ? "Ти готовий" : "ГОТОВИЙ"}
                </button>
              )}
              <button
                type="button"
                onClick={leaveRoom}
                className="min-h-11 xl:min-h-8 rounded-xl border border-red-400/20 bg-red-500/10 px-4 py-2 text-sm xl:px-3 xl:py-1 xl:text-xs text-red-200 hover:bg-red-500/15"
              >
                Вийти з кімнати
              </button>
              {timerEnabled && hasGuest && waitingForReady && (
                <span className="rounded-lg border border-cyan-300/25 bg-cyan-400/10 px-3 py-1 text-xs text-cyan-100">
                  Готові: {readyUserIds.length}/2
                </span>
              )}
              {draftMode === "dual_roster" && hasGuest && (
                <div className="flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-2 py-1">
                  <span className="text-[11px] text-white/65">Першим ходить:</span>
                  <select
                    value={firstTurnUserId ?? ""}
                    onChange={(event) => void setFirstTurnUser(event.target.value)}
                    disabled={!isHost || savingDraft || isDualDraftStarted}
                    className="min-h-11 xl:min-h-8 rounded-md border border-white/10 bg-white/10 px-2 py-1 text-xs text-white outline-none disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {hostPlayer?.user_id && (
                      <option value={hostPlayer.user_id} className="bg-slate-900 text-white">
                        {getDisplayName(hostPlayer) || "Гравець 1"}
                      </option>
                    )}
                    {guestPlayer?.user_id && (
                      <option value={guestPlayer.user_id} className="bg-slate-900 text-white">
                        {getDisplayName(guestPlayer) || "Гравець 2"}
                      </option>
                    )}
                    <option value="random" className="bg-slate-900 text-white">
                      Випадково
                    </option>
                  </select>
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void resetDraftSelections()}
                disabled={!isHost || savingDraft}
                title={isHost ? "Очистити всі імуни/бани/піки" : "Доступно тільки гравцю 1"}
                className="min-h-11 xl:min-h-8 rounded-lg border border-rose-300/30 bg-rose-400/15 px-3 py-1 text-sm xl:px-2.5 xl:text-xs text-rose-100 hover:bg-rose-400/25 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Скинути все
              </button>
              <button
                type="button"
                onClick={() => void loadRoom({ joinIfAvailable: true })}
                className="min-h-11 xl:min-h-8 rounded-lg border border-white/15 bg-white/10 px-3 py-1 text-sm xl:px-2.5 xl:text-xs hover:bg-white/15"
              >
                Оновити
              </button>
            </div>
          </div>
        )}

        <div className="mt-4 min-w-0 rounded-2xl border border-white/10 bg-black/25 p-2 sm:p-4 md:p-5">

          {loading ? (
            <p className="text-sm text-white/70">Завантаження кімнати...</p>
          ) : (
            <div
              className={`grid gap-4 xl:gap-5 2xl:gap-6 ${
                draftMode === "dual_roster"
                  ? "grid-cols-1"
                  : "xl:grid-cols-[minmax(540px,1.3fr)_minmax(460px,1fr)]"
              }`}
            >
              {draftMode === "dual_roster" ? (
                <div className="relative p-1 md:p-2">
                  <div className="relative grid gap-2 lg:grid-cols-2">
                    <div id="draft-selections-panel" role="tabpanel" aria-labelledby="draft-selections-tab" className={mobileDraftView === "selections" ? "contents" : "hidden xl:contents"}>
                    {renderDualSelectionQuarter(
                      `${getDisplayName(hostPlayer) || "Гравець 1"}`,
                      hostBanSelections,
                      hostPickSelections,
                      Math.ceil(pickLimit / 2),
                      dualPickOrderNumbers.host,
                      "host"
                    )}
                    {renderDualSelectionQuarter(
                      `${getDisplayName(guestPlayer) || "Гравець 2"}`,
                      guestBanSelections,
                      guestPickSelections,
                      Math.floor(pickLimit / 2),
                      dualPickOrderNumbers.guest,
                      "guest"
                    )}
                    </div>
                    <div id="draft-characters-panel" role="tabpanel" aria-labelledby="draft-characters-tab" className={mobileDraftView === "characters" ? "contents" : "hidden xl:contents"}>
                    {renderDualRosterQuarter(hostPlayer, "Персонажі")}
                    {renderDualRosterQuarter(guestPlayer, "Персонажі")}                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div id="draft-selections-panel" role="tabpanel" aria-labelledby="draft-selections-tab" className={`${mobileDraftView === "selections" ? "block" : "hidden"} order-1 min-w-0 rounded-2xl border border-violet-300/20 bg-gradient-to-b from-violet-500/16 to-indigo-500/10 p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] sm:p-4 xl:order-2 xl:block`}>
                    <div className="mt-3 rounded-xl border border-white/10 bg-black/20 p-2">
                      <p className="mb-2 text-center text-[11px] uppercase tracking-[0.12em] text-white/60">Кому банимо/пікаємо</p>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => hostPlayer && void setDraftTargetUser(hostPlayer.user_id)}
                          disabled={!hostPlayer || isTargetSelectionLocked || savingDraft}
                          className={`rounded-lg border px-2 py-2 text-xs ${
                            selectedSingleRosterUserId === hostPlayer?.user_id
                              ? "border-emerald-300/40 bg-emerald-500/20 text-emerald-100"
                              : "border-white/15 bg-white/5 text-white/75 hover:bg-white/10"
                          } ${isTargetSelectionLocked ? "cursor-not-allowed opacity-70" : ""}`}
                        >
                          {getDisplayName(hostPlayer) || "Гравець 1"}
                        </button>
                        <button
                          type="button"
                          onClick={() => guestPlayer && void setDraftTargetUser(guestPlayer.user_id)}
                          disabled={!guestPlayer || isTargetSelectionLocked || savingDraft}
                          className={`rounded-lg border px-2 py-2 text-xs ${
                            selectedSingleRosterUserId === guestPlayer?.user_id
                              ? "border-emerald-300/40 bg-emerald-500/20 text-emerald-100"
                              : "border-white/15 bg-white/5 text-white/75 hover:bg-white/10"
                          } ${isTargetSelectionLocked ? "cursor-not-allowed opacity-70" : ""}`}
                        >
                          {getDisplayName(guestPlayer) || "Гравець 2"}
                        </button>
                      </div>
                      <p className="mt-2 text-center text-[10px] text-white/55">
                        {isTargetSelectionLocked
                          ? "Вибір зафіксовано після першого бану/піку."
                          : "Обери гравця перед стартом драфту."}
                      </p>
                    </div>

                    <div className="mt-3">
                      <p className="text-center text-xs uppercase tracking-[0.12em] text-white/55">Бани</p>
                      <div className="mt-2 grid grid-cols-2 justify-items-center gap-2">
                        {Array.from({ length: banLimit }, (_, index) => (
                          <div key={`single-ban-${index}`}>
                            {renderSlot(
                              draft.bans[index],
                              `BAN ${index + 1}`,
                              "ban",
                              index,
                              false,
                              undefined,
                              phase === "ban" && !waitingForReady && index === draft.bans.length
                            )}
                          </div>
                        ))}
                      </div>

                      <div className="mt-4">
                        <p className="text-center text-xs uppercase tracking-[0.12em] text-white/55">Піки</p>
                        <div className="mt-2">
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                            {Array.from({ length: pickLimit }, (_, index) => {
                              const activePickStart = phase === "pick" && !waitingForReady ? draft.picks.length : -1;
                              const activePickEnd =
                                activePickStart >= 0 ? activePickStart + Math.max(singlePickStepRemaining, 1) : -1;

                              return (
                                <div key={`single-pick-${index}`} className="grid content-start justify-items-center gap-2">
                                  {renderSlot(
                                    draft.picks[index],
                                    `PICK ${index + 1}`,
                                    "pick",
                                    index,
                                    false,
                                    undefined,
                                    index >= activePickStart && index < activePickEnd
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div id="draft-characters-panel" role="tabpanel" aria-labelledby="draft-characters-tab" className={`${mobileDraftView === "characters" ? "block" : "hidden"} order-2 min-w-0 xl:order-1 xl:block`}>
                    {renderPlayerPanel(
                      sortedPlayers.find((player) => player.user_id === selectedSingleRosterUserId) ?? null,
                      "Ростер драфту",
                      true
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <AbyssNowPanel className="mt-4" collapsible defaultOpen={false} />

      </section>
    </main>
  );
}
