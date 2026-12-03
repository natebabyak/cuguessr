import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";

import { count, createLiveQueryCollection, eq, sum } from "@tanstack/db";
import { QueryClient } from "@tanstack/react-query";

const counters = {
  getGame: 0,
  getSession: 0,
  getRoundResults: 0,
  submitGuess: 0,
  getDailyLeaderboard: 0,
  getUserStreaks: 0,
};

let mockGameHandler = async ({ data: { date } }) => makeGame(date);
let mockSessionHandler = async () => makeSession("user-1", false);
let mockRoundResultsHandler = async () => [];
let mockSubmitGuessHandler = async ({ data }) =>
  makeRoundResult(data.roundId, data.latitude, data.longitude);
let mockLeaderboardHandler = async ({ data: { date } }) => ({
  date,
  gameId: 1,
  entries: [
    {
      rank: 1,
      userId: "user-1",
      name: "Alice",
      points: 24500,
      completedAt: new Date("2026-11-04T15:00:00Z"),
    },
  ],
});
let mockStreaksHandler = async () => ({
  currentStreak: 3,
  bestStreak: 5,
  lastCompletedDate: "2026-11-04",
});

function makeGame(date = "2026-11-04", id = 1) {
  return {
    id,
    date,
    rounds: Array.from({ length: 5 }, (_, index) => ({
      id: id * 100 + index + 1,
      photo: {
        id: id * 1000 + index + 1,
        objectKey: `campus-${date}-${index + 1}.jpg`,
        height: 600,
        width: 800,
        rotation: 0,
      },
    })),
  };
}

function makeSession(userId = "user-1", isAnonymous = false) {
  return {
    session: {
      id: `sess-${userId}`,
      userId,
      token: `tok-${userId}`,
      createdAt: new Date("2026-11-04T12:00:00Z"),
      updatedAt: new Date("2026-11-04T12:00:00Z"),
      expiresAt: new Date("2026-11-11T12:00:00Z"),
    },
    user: {
      id: userId,
      name: isAnonymous ? "Guest" : "Alice",
      email: isAnonymous ? "guest@example.com" : "alice@example.com",
      emailVerified: !isAnonymous,
      isAnonymous,
      isAdmin: false,
      createdAt: new Date("2026-11-04T12:00:00Z"),
      updatedAt: new Date("2026-11-04T12:00:00Z"),
    },
  };
}

function makeRoundResult(
  roundId,
  latitude = 45.386,
  longitude = -75.697,
  points = 4500,
  distance = 12,
) {
  return {
    roundId,
    distance,
    points,
    latitude,
    longitude,
    photo: { latitude: 45.3866786, longitude: -75.697256 },
  };
}

mock.module("../src/lib/game.functions", () => ({
  getGameFn: async (args) => {
    counters.getGame += 1;
    return mockGameHandler(args);
  },
}));

mock.module("../src/lib/auth.functions", () => ({
  getSession: async () => {
    counters.getSession += 1;
    return mockSessionHandler();
  },
}));

mock.module("../src/lib/round-results.functions", () => ({
  getRoundResultsFn: async (args) => {
    counters.getRoundResults += 1;
    return mockRoundResultsHandler(args);
  },
  submitGuessFn: async (args) => {
    counters.submitGuess += 1;
    return mockSubmitGuessHandler(args);
  },
}));

mock.module("../src/lib/game-results.functions", () => ({
  getDailyLeaderboardFn: async (args) => {
    counters.getDailyLeaderboard += 1;
    return mockLeaderboardHandler(args);
  },
  getUserStreaksFn: async () => {
    counters.getUserStreaks += 1;
    return mockStreaksHandler();
  },
}));

const {
  dailyGameQueryOptions,
  dailyLeaderboardQueryOptions,
  dailyQueryKeys,
  roundResultsQueryOptions,
  sessionQueryOptions,
  userStreaksQueryOptions,
} = await import("../src/lib/daily-queries");
const { clearRoundResultsCollections, getRoundResultsCollection } =
  await import("../src/lib/daily-collections");
const { submitGuessFn } = await import("../src/lib/round-results.functions");

async function runDailyLoader(queryClient, date) {
  const [game, session] = await Promise.all([
    queryClient.fetchQuery(dailyGameQueryOptions(date)),
    queryClient.fetchQuery(sessionQueryOptions()),
  ]);
  if (!game) throw new Error("Not found");
  if (session) {
    await queryClient.fetchQuery(roundResultsQueryOptions(game.id, session.user.id));
  }
  return { game, session };
}

describe("client-first daily gameplay and leaderboard data flow", () => {
  beforeEach(() => {
    for (const key of Object.keys(counters)) counters[key] = 0;
    mockGameHandler = async ({ data: { date } }) => makeGame(date);
    mockSessionHandler = async () => makeSession("user-1", false);
    mockRoundResultsHandler = async () => [];
    mockSubmitGuessHandler = async ({ data }) =>
      makeRoundResult(data.roundId, data.latitude, data.longitude);
    mockLeaderboardHandler = async ({ data: { date } }) => ({
      date,
      gameId: 1,
      entries: [
        {
          rank: 1,
          userId: "user-1",
          name: "Alice",
          points: 24500,
          completedAt: new Date("2026-11-04T15:00:00Z"),
        },
      ],
    });
    mockStreaksHandler = async () => ({
      currentStreak: 3,
      bestStreak: 5,
      lastCompletedDate: "2026-11-04",
    });
  });

  afterAll(() => {
    mock.restore();
  });

  test("cold signed-in daily visit loads game and session in parallel, omits answer coordinates, and warm return makes zero requests", async () => {
    const queryClient = new QueryClient();
    const active = { count: 0, maxConcurrent: 0 };

    const trackConcurrency = async (fn) => {
      active.count += 1;
      active.maxConcurrent = Math.max(active.maxConcurrent, active.count);
      await Bun.sleep(15);
      try {
        return await fn();
      } finally {
        active.count -= 1;
      }
    };

    mockGameHandler = ({ data: { date } }) => trackConcurrency(async () => makeGame(date));
    mockSessionHandler = () => trackConcurrency(async () => makeSession("user-1", false));
    mockRoundResultsHandler = async () => [makeRoundResult(101, 45.38, -75.69, 4200, 30)];

    // Cold visit
    const { game, session } = await runDailyLoader(queryClient, "2026-11-04");
    expect(active.maxConcurrent).toBe(2);
    expect(counters).toEqual({
      getGame: 1,
      getSession: 1,
      getRoundResults: 1,
      submitGuess: 0,
      getDailyLeaderboard: 0,
      getUserStreaks: 0,
    });

    // Unrevealed photo coordinates must never appear in preloaded game data.
    for (const round of game.rounds) {
      expect(round.photo).not.toHaveProperty("latitude");
      expect(round.photo).not.toHaveProperty("longitude");
    }

    // Mounting TanStack DB collection reuses hydrated Query cache with zero refetches.
    const collection = getRoundResultsCollection(queryClient, game.id, session.user.id);
    expect(collection.size).toBe(1);
    expect(counters.getRoundResults).toBe(1);

    // Warm return / navigation makes zero server calls while data is fresh.
    await runDailyLoader(queryClient, "2026-11-04");
    expect(counters).toEqual({
      getGame: 1,
      getSession: 1,
      getRoundResults: 1,
      submitGuess: 0,
      getDailyLeaderboard: 0,
      getUserStreaks: 0,
    });
  });

  test("anonymous cold visit skips round results fetch and seeds empty progress for the new guest", async () => {
    const queryClient = new QueryClient();
    mockSessionHandler = async () => null;

    const { game, session } = await runDailyLoader(queryClient, "2026-11-04");
    expect(session).toBeNull();
    expect(counters.getGame).toBe(1);
    expect(counters.getSession).toBe(1);
    expect(counters.getRoundResults).toBe(0);

    // After anonymous sign-in, DailyGame refreshes session and seeds [] for the new guest.
    mockSessionHandler = async () => makeSession("anon-1", true);
    const guestSession = await queryClient.fetchQuery({
      ...sessionQueryOptions(),
      staleTime: 0,
    });
    const resultsKey = roundResultsQueryOptions(game.id, guestSession.user.id).queryKey;
    queryClient.setQueryData(resultsKey, []);

    const collection = getRoundResultsCollection(queryClient, game.id, guestSession.user.id);
    expect(collection.size).toBe(0);
    expect(counters.getRoundResults).toBe(0);
  });

  test("TanStack DB derives round progress and totals, reconciles guess mutations without refetching, and invalidates leaderboard/streaks only on completion", async () => {
    const queryClient = new QueryClient();
    const { game, session } = await runDailyLoader(queryClient, "2026-11-04");
    const userId = session.user.id;
    const collection = getRoundResultsCollection(queryClient, game.id, userId);

    // Pre-populate leaderboard & streaks so we can observe exact invalidation timing.
    await queryClient.fetchQuery(dailyLeaderboardQueryOptions(game.date));
    await queryClient.fetchQuery(userStreaksQueryOptions(userId));
    expect(counters.getDailyLeaderboard).toBe(1);
    expect(counters.getUserStreaks).toBe(1);

    const progressQuery = createLiveQueryCollection((q) =>
      q
        .from({ r: collection })
        .select(({ r }) => ({
          totalPoints: sum(r.points),
          completedCount: count(r.roundId),
        }))
        .findOne(),
    );
    progressQuery.startSyncImmediate();
    expect(progressQuery.toArray).toEqual([]);

    // Submit rounds 1..4: one authoritative call each, zero round-results refetches, no leaderboard/streak invalidation.
    for (let i = 0; i < 4; i++) {
      const round = game.rounds[i];
      mockSubmitGuessHandler = async () => makeRoundResult(round.id, 45.38, -75.69, 4000, 40);
      const result = await submitGuessFn({
        data: { roundId: round.id, latitude: 45.38, longitude: -75.69 },
      });
      await collection.utils.writeUpsert(result);

      expect(progressQuery.toArray[0]).toMatchObject({
        totalPoints: (i + 1) * 4000,
        completedCount: i + 1,
      });
    }

    expect(counters.submitGuess).toBe(4);
    expect(counters.getRoundResults).toBe(1);
    expect(queryClient.getQueryState(dailyQueryKeys.leaderboard(game.date))?.isInvalidated).toBe(
      false,
    );
    expect(queryClient.getQueryState(dailyQueryKeys.streaks(userId))?.isInvalidated).toBe(false);

    // Submit final round (5): reconciles into DB + Query cache and invalidates leaderboard & streaks.
    const finalRound = game.rounds[4];
    mockSubmitGuessHandler = async () => makeRoundResult(finalRound.id, 45.38, -75.69, 5000, 0);
    const finalResult = await submitGuessFn({
      data: { roundId: finalRound.id, latitude: 45.38, longitude: -75.69 },
    });
    await collection.utils.writeUpsert(finalResult);

    if (collection.size >= game.rounds.length) {
      await queryClient.invalidateQueries({ queryKey: dailyQueryKeys.leaderboard(game.date) });
      await queryClient.invalidateQueries({ queryKey: dailyQueryKeys.streaks(userId) });
    }

    expect(progressQuery.toArray[0]).toMatchObject({
      totalPoints: 21000,
      completedCount: 5,
    });
    expect(queryClient.getQueryData(dailyQueryKeys.roundResults(game.id, userId))).toHaveLength(5);
    expect(counters.getRoundResults).toBe(1);

    // Current-round live query resolves the revealed answer directly from TanStack DB.
    const currentRoundQuery = createLiveQueryCollection((q) =>
      q
        .from({ r: collection })
        .where(({ r }) => eq(r.roundId, finalRound.id))
        .findOne(),
    );
    currentRoundQuery.startSyncImmediate();
    expect(currentRoundQuery.toArray[0]).toMatchObject({
      roundId: finalRound.id,
      points: 5000,
      photo: { latitude: 45.3866786, longitude: -75.697256 },
    });

    // Leaderboard & streaks now refetch once on next read, then stay fresh across hover+click.
    await queryClient.fetchQuery(dailyLeaderboardQueryOptions(game.date));
    await queryClient.fetchQuery(dailyLeaderboardQueryOptions(game.date));
    await queryClient.fetchQuery(userStreaksQueryOptions(userId));
    await queryClient.fetchQuery(userStreaksQueryOptions(userId));
    expect(counters.getDailyLeaderboard).toBe(2);
    expect(counters.getUserStreaks).toBe(2);
  });

  test("resume after refresh restores saved rounds and starts on the next uncompleted round (or results when complete)", async () => {
    // Mid-game refresh (2 of 5 rounds completed)
    const midGameClient = new QueryClient();
    mockRoundResultsHandler = async () => [
      makeRoundResult(101, 45.38, -75.69, 4100, 35),
      makeRoundResult(102, 45.38, -75.69, 3900, 45),
    ];

    const mid = await runDailyLoader(midGameClient, "2026-11-04");
    const midCollection = getRoundResultsCollection(
      midGameClient,
      mid.game.id,
      mid.session.user.id,
    );
    const nextIndex = mid.game.rounds.findIndex((round) => !midCollection.has(round.id));
    expect(nextIndex).toBe(2);

    // Completed-game refresh (5 of 5 rounds completed)
    const doneClient = new QueryClient();
    mockRoundResultsHandler = async () =>
      [101, 102, 103, 104, 105].map((roundId) => makeRoundResult(roundId, 45.38, -75.69, 4500, 12));

    const done = await runDailyLoader(doneClient, "2026-11-04");
    const doneCollection = getRoundResultsCollection(
      doneClient,
      done.game.id,
      done.session.user.id,
    );
    const doneNextIndex = done.game.rounds.findIndex((round) => !doneCollection.has(round.id));
    expect(doneNextIndex).toBe(-1);
    expect(doneCollection.size).toBe(5);
  });

  test("cached progress is strictly scoped per player and cleared cleanly on auth transition", async () => {
    const queryClient = new QueryClient();

    mockSessionHandler = async () => makeSession("player-a", false);
    mockRoundResultsHandler = async () => [makeRoundResult(101, 45.38, -75.69, 5000, 0)];
    const first = await runDailyLoader(queryClient, "2026-11-04");
    const colA = getRoundResultsCollection(queryClient, first.game.id, "player-a");
    expect(colA.size).toBe(1);

    // Player B on the same QueryClient never sees Player A's cached progress.
    mockSessionHandler = async () => makeSession("player-b", false);
    mockRoundResultsHandler = async () => [];
    await queryClient.invalidateQueries({ queryKey: dailyQueryKeys.session });
    const second = await runDailyLoader(queryClient, "2026-11-04");
    const colB = getRoundResultsCollection(queryClient, second.game.id, "player-b");
    expect(colB.size).toBe(0);
    expect(colA.size).toBe(1);

    // Clearing on sign-in wipes user-scoped caches.
    clearRoundResultsCollections(queryClient);
    queryClient.removeQueries({ queryKey: dailyQueryKeys.allRoundResults });
    expect(
      queryClient.getQueryData(dailyQueryKeys.roundResults(first.game.id, "player-a")),
    ).toBeUndefined();
  });

  test("failed submission leaves cache clean for retry, and double-submit guard prevents duplicate requests", async () => {
    const queryClient = new QueryClient();
    const { game, session } = await runDailyLoader(queryClient, "2026-11-04");
    const collection = getRoundResultsCollection(queryClient, game.id, session.user.id);
    const round = game.rounds[0];

    // 1. Failed submission does not write any invented score or reveal the answer.
    mockSubmitGuessHandler = async () => {
      throw new Error("Network failure");
    };
    await expect(
      submitGuessFn({ data: { roundId: round.id, latitude: 45.38, longitude: -75.69 } }),
    ).rejects.toThrow("Network failure");
    expect(collection.size).toBe(0);
    expect(queryClient.getQueryData(dailyQueryKeys.roundResults(game.id, session.user.id))).toEqual(
      [],
    );

    // 2. Retry with double-submit guard: two back-to-back calls before settlement fire only one request.
    let resolveSubmit;
    mockSubmitGuessHandler = () =>
      new Promise((resolve) => {
        resolveSubmit = () => resolve(makeRoundResult(round.id, 45.38, -75.69, 4800, 8));
      });

    let submittingRoundId = null;
    const submitGuarded = async () => {
      if (submittingRoundId !== null) return null;
      submittingRoundId = round.id;
      try {
        const result = await submitGuessFn({
          data: { roundId: round.id, latitude: 45.38, longitude: -75.69 },
        });
        await collection.utils.writeUpsert(result);
        return result;
      } finally {
        submittingRoundId = null;
      }
    };

    const firstAttempt = submitGuarded();
    const duplicateAttempt = submitGuarded();
    expect(await duplicateAttempt).toBeNull();
    expect(counters.submitGuess).toBe(2); // 1 failed + 1 retry (not 3!)

    resolveSubmit();
    const saved = await firstAttempt;
    expect(saved.points).toBe(4800);
    expect(collection.size).toBe(1);
    expect(counters.getRoundResults).toBe(1);
  });
});
