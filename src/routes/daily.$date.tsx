import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";

import { DailyGame } from "#/components/daily-game";
import {
  dailyGameQueryOptions,
  roundResultsQueryOptions,
  sessionQueryOptions,
} from "#/lib/daily-queries";
import { isAvailableGameDate } from "#/lib/game";

export const Route = createFileRoute("/daily/$date")({
  loader: async ({ context: { queryClient }, params }) => {
    if (!isAvailableGameDate(params.date)) throw notFound();

    const [game, session] = await Promise.all([
      queryClient.fetchQuery(dailyGameQueryOptions(params.date)),
      queryClient.fetchQuery(sessionQueryOptions()),
    ]);
    if (!game) throw notFound();

    if (session) {
      await queryClient.fetchQuery(roundResultsQueryOptions(game.id, session.user.id));
    }

    return { date: params.date };
  },
  component: RouteComponent,
});

function RouteComponent() {
  const { date } = Route.useLoaderData();
  const { data: game } = useSuspenseQuery(dailyGameQueryOptions(date));

  if (!game) throw notFound();

  return <DailyGame key={game.id} game={game} />;
}
