import { queryOptions } from "@tanstack/react-query";

import { getSession } from "./auth.functions";
import { getDailyLeaderboardFn, getUserStreaksFn } from "./game-results.functions";
import { getGameFn } from "./game.functions";
import { getRoundResultsFn } from "./round-results.functions";

export const GAME_STALE_TIME_MS = 5 * 60 * 1000;
export const ROUND_RESULTS_STALE_TIME_MS = 5 * 60 * 1000;
export const LEADERBOARD_STALE_TIME_MS = 60 * 1000;
export const SESSION_STALE_TIME_MS = 60 * 1000;
export const STREAKS_STALE_TIME_MS = 5 * 60 * 1000;

export const dailyQueryKeys = {
  session: ["auth", "session"] as const,
  game: (date: string) => ["daily", "game", date] as const,
  allRoundResults: ["daily", "round-results"] as const,
  roundResults: (gameId: number, userId: string) =>
    ["daily", "round-results", gameId, userId] as const,
  leaderboard: (date: string) => ["daily", "leaderboard", date] as const,
  allStreaks: ["daily", "streaks"] as const,
  streaks: (userId: string) => ["daily", "streaks", userId] as const,
};

export type RoundResult = Awaited<ReturnType<typeof getRoundResultsFn>>[number];

export type DailyGameData = {
  id: number;
  date: string;
  rounds: {
    id: number;
    photo: {
      id: number;
      objectKey: string;
      height: number;
      width: number;
      rotation: number;
    };
  }[];
};

export function sessionQueryOptions() {
  return queryOptions({
    queryKey: dailyQueryKeys.session,
    queryFn: () => getSession(),
    staleTime: SESSION_STALE_TIME_MS,
  });
}

export function dailyGameQueryOptions(date: string) {
  return queryOptions({
    queryKey: dailyQueryKeys.game(date),
    queryFn: async (): Promise<DailyGameData | null> => {
      const game = await getGameFn({ data: { date } });
      if (!game) return null;

      const rounds = game.rounds.flatMap((round) =>
        round.photo ? [{ ...round, photo: round.photo }] : [],
      );
      if (rounds.length === 0 || rounds.length !== game.rounds.length) return null;

      return { ...game, rounds };
    },
    staleTime: GAME_STALE_TIME_MS,
  });
}

export function fetchRoundResults(gameId: number) {
  return getRoundResultsFn({ data: { gameId } });
}

export function roundResultsQueryOptions(gameId: number, userId: string) {
  return queryOptions({
    queryKey: dailyQueryKeys.roundResults(gameId, userId),
    queryFn: () => fetchRoundResults(gameId),
    staleTime: ROUND_RESULTS_STALE_TIME_MS,
  });
}

export function dailyLeaderboardQueryOptions(date: string) {
  return queryOptions({
    queryKey: dailyQueryKeys.leaderboard(date),
    queryFn: () => getDailyLeaderboardFn({ data: { date } }),
    staleTime: LEADERBOARD_STALE_TIME_MS,
  });
}

export function userStreaksQueryOptions(userId: string) {
  return queryOptions({
    queryKey: dailyQueryKeys.streaks(userId),
    queryFn: () => getUserStreaksFn(),
    staleTime: STREAKS_STALE_TIME_MS,
  });
}
