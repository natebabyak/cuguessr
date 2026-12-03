import { queryCollectionOptions } from "@tanstack/query-db-collection";
import { createCollection } from "@tanstack/react-db";
import type { QueryClient } from "@tanstack/react-query";

import {
  dailyQueryKeys,
  fetchRoundResults,
  ROUND_RESULTS_STALE_TIME_MS,
  type RoundResult,
} from "./daily-queries";

function createRoundResultsCollection(queryClient: QueryClient, gameId: number, userId: string) {
  return createCollection(
    queryCollectionOptions<RoundResult>({
      id: `round-results:${gameId}:${userId}`,
      queryKey: dailyQueryKeys.roundResults(gameId, userId),
      queryFn: () => fetchRoundResults(gameId),
      staleTime: ROUND_RESULTS_STALE_TIME_MS,
      queryClient,
      getKey: (item) => item.roundId,
      startSync: true,
    }),
  );
}

export type RoundResultsCollection = ReturnType<typeof createRoundResultsCollection>;

const collectionsByClient = new WeakMap<QueryClient, Map<string, RoundResultsCollection>>();

export function getRoundResultsCollection(
  queryClient: QueryClient,
  gameId: number,
  userId: string,
): RoundResultsCollection {
  let byKey = collectionsByClient.get(queryClient);
  if (!byKey) {
    byKey = new Map();
    collectionsByClient.set(queryClient, byKey);
  }

  const cacheKey = `${gameId}:${userId}`;
  let collection = byKey.get(cacheKey);
  if (!collection) {
    collection = createRoundResultsCollection(queryClient, gameId, userId);
    byKey.set(cacheKey, collection);
  }

  return collection;
}

export function clearRoundResultsCollections(queryClient: QueryClient) {
  collectionsByClient.delete(queryClient);
}
