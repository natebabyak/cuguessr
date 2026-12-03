import { count, eq, sum, useLiveQuery } from "@tanstack/react-db";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Feature, LineString } from "geojson";
import {
  ArrowLeft,
  ArrowRight,
  LoaderCircle,
  MapPin,
  MapPinCheckInside,
  MapPinSearch,
  Navigation,
  Send,
} from "lucide-react";
import { animate } from "motion";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Layer, Marker, Source, type MapRef } from "react-map-gl/maplibre";

import { authClient } from "#/lib/auth-client";
import { DEFAULT_LAT, DEFAULT_LNG, DEFAULT_ZOOM } from "#/lib/constants";
import { getRoundResultsCollection } from "#/lib/daily-collections";
import {
  dailyQueryKeys,
  roundResultsQueryOptions,
  sessionQueryOptions,
  type DailyGameData,
} from "#/lib/daily-queries";
import { submitGuessFn } from "#/lib/round-results.functions";
import type { Coordinates } from "#/lib/scoring";

import { AppMap } from "./app-map";
import CountUp from "./CountUp";
import { PhotoModal } from "./photo-modal";
import { ReportModal } from "./report-modal";
import { Results } from "./results";
import { Button, buttonVariants } from "./ui/button";
import { ButtonGroup } from "./ui/button-group";
import { Item, ItemContent, ItemDescription, ItemTitle } from "./ui/item";
import { toast } from "./ui/toast";

export function DailyGame({ game }: { game: DailyGameData }) {
  const queryClient = useQueryClient();
  const { data: session, isPending: isSessionPending } = useQuery(sessionQueryOptions());
  const userId = session?.user.id;

  const roundResultsCollection = useMemo(
    () => (userId ? getRoundResultsCollection(queryClient, game.id, userId) : null),
    [queryClient, game.id, userId],
  );

  const { data: roundResults = [] } = useLiveQuery({
    queryKey: ["daily-round-results", game.id, userId ?? "guest"],
    query: (q) => (roundResultsCollection ? q.from({ r: roundResultsCollection }) : undefined),
  });

  const { data: progress } = useLiveQuery({
    queryKey: ["daily-round-progress", game.id, userId ?? "guest"],
    query: (q) =>
      roundResultsCollection
        ? q
            .from({ r: roundResultsCollection })
            .select(({ r }) => ({
              totalPoints: sum(r.points),
              completedCount: count(r.roundId),
            }))
            .findOne()
        : undefined,
  });

  const sessionRequest = useRef(false);
  const submittingRoundRef = useRef<number | null>(null);
  const mapRef = useRef<MapRef>(null);
  const [cursor, setCursor] = useState<"crosshair" | "grabbing">("crosshair");
  const [guess, setGuess] = useState<Coordinates | null>(null);
  const [roundIndex, setRoundIndex] = useState(() =>
    game.rounds.findIndex((round) => !roundResults.some((result) => result.roundId === round.id)),
  );
  const [isRoundOver, setIsRoundOver] = useState(false);
  const [isPhotoOpen, setIsPhotoOpen] = useState(true);
  const [showResults, setShowResults] = useState(() => roundIndex === -1);
  const [sessionError, setSessionError] = useState(false);

  const createGuestSession = useCallback(async () => {
    if (sessionRequest.current) return;
    sessionRequest.current = true;
    setSessionError(false);
    try {
      const result = await authClient.signIn.anonymous();
      if (result.error) throw new Error(result.error.message);

      const nextSession = await queryClient.fetchQuery({
        ...sessionQueryOptions(),
        staleTime: 0,
      });
      if (!nextSession) throw new Error("Missing guest session");

      const resultsKey = roundResultsQueryOptions(game.id, nextSession.user.id).queryKey;
      if (queryClient.getQueryData(resultsKey) === undefined) {
        queryClient.setQueryData(resultsKey, []);
      }
    } catch {
      setSessionError(true);
      toast.add({ title: "Couldn’t start your game session. Please try again.", type: "error" });
    } finally {
      sessionRequest.current = false;
    }
  }, [game.id, queryClient]);

  useEffect(() => {
    if (!isSessionPending && !session) void createGuestSession();
  }, [isSessionPending, session, createGuestSession]);

  const currentRound = game.rounds[roundIndex];
  const currentRoundId = currentRound?.id;

  const { data: currentResult } = useLiveQuery({
    queryKey: ["daily-current-round", game.id, userId ?? "guest", currentRoundId ?? -1],
    query: (q) =>
      roundResultsCollection && currentRoundId !== undefined
        ? q
            .from({ r: roundResultsCollection })
            .where(({ r }) => eq(r.roundId, currentRoundId))
            .findOne()
        : undefined,
  });

  const totalPoints = progress?.totalPoints ?? 0;
  const completedCount = progress?.completedCount ?? 0;
  const hasRemainingRounds = completedCount < game.rounds.length;
  const answer = isRoundOver ? currentResult?.photo : undefined;

  const submitGuessMutation = useMutation({
    mutationFn: (input: { roundId: number; latitude: number; longitude: number }) =>
      submitGuessFn({ data: input }),
    onSuccess: async (result) => {
      const activeCollection =
        roundResultsCollection ??
        (userId ? getRoundResultsCollection(queryClient, game.id, userId) : null);
      if (activeCollection) {
        await activeCollection.utils.writeUpsert(result);
      }

      setGuess({ latitude: result.latitude, longitude: result.longitude });
      setIsPhotoOpen(false);
      setIsRoundOver(true);

      const nextCompletedCount = activeCollection ? activeCollection.size : completedCount + 1;
      if (nextCompletedCount >= game.rounds.length) {
        void queryClient.invalidateQueries({ queryKey: dailyQueryKeys.leaderboard(game.date) });
        if (session && !session.user.isAnonymous) {
          void queryClient.invalidateQueries({ queryKey: dailyQueryKeys.streaks(session.user.id) });
        }
      }
    },
    onError: () => {
      toast.add({ title: "Couldn’t save your guess. Please try again.", type: "error" });
    },
    onSettled: () => {
      submittingRoundRef.current = null;
    },
  });

  const isSubmitting = submitGuessMutation.isPending;

  const line = useMemo<Feature<LineString> | null>(() => {
    if (!guess || !answer) return null;
    return {
      type: "Feature",
      properties: {},
      geometry: {
        type: "LineString",
        coordinates: [
          [guess.longitude, guess.latitude],
          [answer.longitude, answer.latitude],
        ],
      },
    };
  }, [guess, answer]);

  useEffect(() => {
    if (showResults || !isRoundOver || !guess || !answer || !mapRef.current) return;
    const map = mapRef.current;
    map.flyTo({ center: [guess.longitude, guess.latitude], zoom: 20, duration: 1000 });

    let animation: ReturnType<typeof animate> | undefined;
    const timeout = window.setTimeout(() => {
      animation = animate(0, 1, {
        duration: 2,
        ease: "easeInOut",
        onUpdate: (progress) => {
          if (map.getMap().getLayer("guess-line")) {
            map
              .getMap()
              .setPaintProperty("guess-line", "line-gradient", [
                "step",
                ["line-progress"],
                "#16a34a",
                progress,
                "rgba(0,0,0,0)",
              ]);
          }
        },
      });
      map.fitBounds(
        [
          [Math.min(guess.longitude, answer.longitude), Math.min(guess.latitude, answer.latitude)],
          [Math.max(guess.longitude, answer.longitude), Math.max(guess.latitude, answer.latitude)],
        ],
        {
          bearing: 0,
          maxZoom: 20,
          duration: 2000,
          padding: { top: 100, bottom: 260, left: 50, right: 50 },
        },
      );
    }, 1000);

    return () => {
      window.clearTimeout(timeout);
      animation?.stop();
    };
  }, [isRoundOver, guess, answer, showResults]);

  function handleSubmitGuess() {
    if (
      !guess ||
      !currentRound ||
      !session ||
      isRoundOver ||
      submitGuessMutation.isPending ||
      submittingRoundRef.current !== null
    ) {
      return;
    }

    submittingRoundRef.current = currentRound.id;
    submitGuessMutation.mutate({ roundId: currentRound.id, ...guess });
  }

  function nextRound() {
    if (!hasRemainingRounds) {
      setShowResults(true);
      return;
    }
    const nextIndex = game.rounds.findIndex(
      (round) => !roundResults.some((result) => result.roundId === round.id),
    );
    if (nextIndex === -1) {
      setShowResults(true);
      return;
    }
    setRoundIndex(nextIndex);
    setIsRoundOver(false);
    setGuess(null);
    setIsPhotoOpen(true);
    mapRef.current?.flyTo({
      center: [DEFAULT_LNG, DEFAULT_LAT],
      zoom: DEFAULT_ZOOM,
      bearing: 0,
      duration: 1000,
    });
  }

  if (showResults) {
    const orderedResults = game.rounds.flatMap((round) =>
      roundResults.filter((result) => result.roundId === round.id),
    );
    return <Results date={game.date} roundResults={orderedResults} />;
  }

  return (
    <AppMap
      ref={mapRef}
      cursor={cursor}
      initialViewState={{ latitude: DEFAULT_LAT, longitude: DEFAULT_LNG, zoom: DEFAULT_ZOOM }}
      onClick={(event) => {
        if (!isRoundOver && !isSubmitting)
          setGuess({ latitude: event.lngLat.lat, longitude: event.lngLat.lng });
      }}
      onMouseDown={() => setCursor("grabbing")}
      onMouseUp={() => setCursor("crosshair")}
      onMouseOut={() => setCursor("crosshair")}
    >
      {guess && (
        <Marker
          anchor="bottom"
          draggable={!isRoundOver && !isSubmitting}
          latitude={guess.latitude}
          longitude={guess.longitude}
          onClick={(event) => event.originalEvent.stopPropagation()}
          onDrag={(event) => {
            if (!isRoundOver && !isSubmitting)
              setGuess({ latitude: event.lngLat.lat, longitude: event.lngLat.lng });
          }}
        >
          <MapPin
            aria-label="Your guess"
            className="text-primary size-8 fill-white dark:fill-black"
          />
        </Marker>
      )}
      {answer && line && (
        <>
          <Marker anchor="bottom" latitude={answer.latitude} longitude={answer.longitude}>
            <MapPinCheckInside
              aria-label="Correct location"
              className="size-8 fill-white text-green-500 dark:fill-black"
            />
          </Marker>
          <Source id="guess-line-source" type="geojson" lineMetrics data={line}>
            <Layer
              id="guess-line"
              type="line"
              layout={{ "line-cap": "round", "line-join": "round" }}
              paint={{
                "line-width": 3,
                "line-gradient": ["step", ["line-progress"], "#16a34a", 0, "rgba(0,0,0,0)"],
              }}
            />
          </Source>
        </>
      )}
      <Link to="/" className={buttonVariants({ size: "lg", className: "absolute top-4 left-4" })}>
        <ArrowLeft />
        Back
      </Link>
      {!isRoundOver && (
        <Item variant="outline" className="bg-card absolute top-4 right-4 w-fit gap-6 shadow-md">
          <ItemContent>
            <ItemDescription>Round</ItemDescription>
            <ItemTitle className="text-2xl">
              {roundIndex + 1}/{game.rounds.length}
            </ItemTitle>
          </ItemContent>
          <ItemContent>
            <ItemDescription>Points</ItemDescription>
            <ItemTitle className="text-2xl">{totalPoints.toLocaleString()}</ItemTitle>
          </ItemContent>
        </Item>
      )}
      {!isRoundOver && currentRound?.photo && (
        <div className="absolute bottom-12 left-4">
          <PhotoModal
            key={currentRound.id}
            {...currentRound.photo}
            open={isPhotoOpen}
            onOpenChange={setIsPhotoOpen}
            triggerClassName=""
          />
        </div>
      )}
      {!isRoundOver && (
        <div className="absolute right-4 bottom-12 flex flex-col items-end gap-3">
          <ButtonGroup orientation="vertical">
            <Button
              disabled={!guess}
              title="Go to marker"
              aria-label="Go to marker"
              onClick={() =>
                guess &&
                mapRef.current?.flyTo({ center: [guess.longitude, guess.latitude], zoom: 20 })
              }
            >
              <MapPinSearch />
            </Button>
            <Button
              title="Recenter"
              aria-label="Recenter"
              onClick={() =>
                mapRef.current?.flyTo({
                  center: [DEFAULT_LNG, DEFAULT_LAT],
                  zoom: DEFAULT_ZOOM,
                  bearing: 0,
                })
              }
            >
              <Navigation />
            </Button>
          </ButtonGroup>
          {sessionError ? (
            <Button onClick={() => void createGuestSession()}>Retry sign-in</Button>
          ) : (
            <Button
              disabled={!guess || isSubmitting || isSessionPending || !session}
              onClick={handleSubmitGuess}
              size="lg"
              className="shadow-md"
            >
              {isSubmitting ? <LoaderCircle className="animate-spin" /> : <Send />}
              {isSubmitting ? "Submitting…" : "Submit Guess"}
            </Button>
          )}
        </div>
      )}
      {isRoundOver && currentResult && (
        <div className="absolute right-4 bottom-12 left-4 grid gap-3" aria-live="polite">
          {currentRound?.photo && (
            <div className="flex gap-3">
              <PhotoModal
                {...currentRound.photo}
                open={isPhotoOpen}
                onOpenChange={setIsPhotoOpen}
                triggerClassName=""
              />
              <ReportModal key={currentRound.id} photoId={currentRound.photo.id} />
            </div>
          )}
          <Item variant="outline" className="bg-card grid grid-cols-3 shadow-md md:grid-cols-4">
            <ItemContent>
              <ItemDescription>Distance</ItemDescription>
              <ItemTitle>
                <CountUp to={Math.round(currentResult.distance)} /> m
              </ItemTitle>
            </ItemContent>
            <ItemContent>
              <ItemDescription>Points</ItemDescription>
              <ItemTitle>
                <CountUp to={currentResult.points} />
              </ItemTitle>
            </ItemContent>
            <ItemContent>
              <ItemDescription>Total Points</ItemDescription>
              <ItemTitle>
                <CountUp from={totalPoints - currentResult.points} to={totalPoints} />
              </ItemTitle>
            </ItemContent>
            <Button onClick={nextRound} size="lg" className="col-span-3 md:col-span-1">
              {hasRemainingRounds ? "Next Round" : "Results"}
              <ArrowRight />
            </Button>
          </Item>
        </div>
      )}
    </AppMap>
  );
}
