import { expect, test } from 'bun:test';
import { conditionChips, conditionsText, skyChip } from '../src/conditions';
import { regionUnits } from '../src/format';
import type { Conditions, Departure, Levels, Preferences } from '../src/types';

const conditions = {
  temperatureC: { minimum: 12, maximum: 15 },
  averageWindSpeedKph: 10,
  averageHeadwindKph: 2,
  averageTailwindKph: 8,
  averageCrosswindKph: 3,
  maximumPrecipitationProbability: 0.05,
};
const departure = (
  at: string,
  score: number,
  status: Departure['standards']['status'] = 'meets',
  failures: Departure['standards']['failures'] = [],
): Departure => ({
  date: at.slice(0, 10),
  departureAt: at,
  finishAt: new Date(Date.parse(at) + 2 * 3_600_000).toISOString(),
  score,
  standards: { status, failures },
  conditions,
});
const prefs: Preferences = {
  temperature: { comfortMinC: 12, comfortMaxC: 22 },
  wind: { comfortableHeadwindKph: 15, comfortableCrosswindKph: 20 },
  climbing: { preference: 'neutral' },
  distance: { minKm: 20, maxKm: 40 },
  minimumStandards: { maximumGustKph: 40, maximumPrecipitationRateMmH: 2 },
};

test('the wind chip shows the wind, never the gusts: they live in its dropdown', () => {
  const c: Conditions = {
    temperatureC: { minimum: 19.6, maximum: 19.9 },
    averageWindSpeedKph: 8,
    averageHeadwindKph: 0,
    averageCrosswindKph: 16,
    averageTailwindKph: 0,
    maximumPrecipitationProbability: 0,
    maximumGustKph: 49.9,
    gustExposure: {
      directionBasis: 'prevailing-wind-estimate',
      maximumAdverseKph: 49.9,
    },
  };
  const gusty = {
    temperature: prefs.temperature,
    wind: { ...prefs.wind, comfortableGustKph: 25 },
  };
  const chips = conditionChips(c, regionUnits('en-GB'), gusty);
  expect(chips[0]?.text).toBe('20°C');
  // Gusts past comfort leave a gentle wind green.
  expect(chips[1]).toEqual({
    icon: 'wind',
    text: '5 mph',
    label: 'Wind 5 mph',
    warn: false,
  });
  // A strong crosswind is amber for the wind itself.
  expect(
    conditionChips(
      {
        ...c,
        averageWindSpeedKph: 40,
        windDistanceFractions: { headwind: 0, tailwind: 0, crosswind: 1 },
      },
      regionUnits('en-GB'),
      gusty,
    )[1],
  ).toEqual({
    icon: 'wind',
    text: '25 mph crosswind',
    label: 'Crosswind 25 mph',
    warn: true,
  });
});

test('condition chips: temperature, wind, rain, amber where it lowers the score', () => {
  const calm = {
    temperatureC: { minimum: 9.6, maximum: 11.4 },
    averageWindSpeedKph: 3.2,
    averageHeadwindKph: 1,
    averageTailwindKph: 2,
    averageCrosswindKph: 1,
    maximumPrecipitationProbability: 0.04,
  };
  const comfort = { comfortMinC: 8, comfortMaxC: 20 };
  const chips = (c: Partial<Conditions>) =>
    conditionChips({ ...calm, ...c }, undefined, { temperature: comfort }).map(
      (chip) =>
        `${chip.icon} ${chip.text} | ${chip.label}${chip.warn ? ' !' : ''}`,
    );

  // Calm: speed only, even with fractions; no summary yet and a low chance reads dry.
  expect(
    chips({
      windDistanceFractions: { headwind: 0.1, tailwind: 0.8, crosswind: 0.1 },
    }),
  ).toEqual([
    'temperature 10–11°C | Temperature 10–11°C',
    'wind 3 km/h | Wind 3 km/h',
    'dry Dry | Dry, no rain',
  ]);
  // Amber when the speed shown beats the rider's comfort for its direction (15 head, 20 cross here);
  // a mix is held to the headwind comfort; tailwinds never.
  const windy = (
    f: Record<'headwind' | 'tailwind' | 'crosswind', number>,
    kph = 18,
  ) => chips({ averageWindSpeedKph: kph, windDistanceFractions: f })[1];
  expect(windy({ headwind: 0.1, tailwind: 0.6, crosswind: 0.3 }, 30)).toBe(
    'wind 30 km/h tailwind | Tailwind 30 km/h',
  );
  expect(windy({ headwind: 0.2, tailwind: 0.2, crosswind: 0.6 })).toBe(
    'wind 18 km/h crosswind | Crosswind 18 km/h',
  );
  expect(windy({ headwind: 0.2, tailwind: 0.2, crosswind: 0.6 }, 22)).toBe(
    'wind 22 km/h crosswind | Crosswind 22 km/h !',
  );
  expect(windy({ headwind: 0.6, tailwind: 0.2, crosswind: 0.2 })).toBe(
    'wind 18 km/h headwind | Headwind 18 km/h !',
  );
  expect(windy({ headwind: 0.4, tailwind: 0.3, crosswind: 0.3 })).toBe(
    'wind 18 km/h | Wind 18 km/h !',
  );
  expect(windy({ headwind: 0.4, tailwind: 0.3, crosswind: 0.3 }, 12)).toBe(
    'wind 12 km/h | Wind 12 km/h',
  );
  // Before the API ships fractions, the speed alone.
  expect(chips({ averageWindSpeedKph: 15 })[1]).toBe(
    'wind 15 km/h | Wind 15 km/h',
  );
  // Prefer calm: any named wind lowers the score, a tailwind too; below it stays green.
  const ideal = (preferTailwind: boolean | undefined, kph: number) =>
    conditionChips(
      {
        ...calm,
        averageWindSpeedKph: kph,
        windDistanceFractions: { headwind: 0.1, tailwind: 0.8, crosswind: 0.1 },
      },
      undefined,
      {
        wind: {
          comfortableHeadwindKph: 15,
          comfortableCrosswindKph: 20,
          preferTailwind,
        },
      },
    )[1]?.warn;
  expect(ideal(false, 10)).toBe(true);
  expect(ideal(undefined, 12)).toBe(true); // the API's default
  expect(ideal(false, 9)).toBe(false);
  expect(ideal(true, 30)).toBe(false);

  // Outside the comfort range; one rounded value shows once.
  expect(chips({ temperatureC: { minimum: 6.6, maximum: 7.4 } })[0]).toBe(
    'temperature 7°C | Temperature 7°C !',
  );
  expect(conditionChips(calm)[0]?.warn).toBe(false);

  // Rain: the API's summary, else the chance.
  expect(chips({ precipitationSummary: 'light_showers' })[2]).toBe(
    'wet Light showers | Rain: light showers !',
  );
  expect(
    chips({
      precipitationSummary: 'dry',
      maximumPrecipitationProbability: 0.2,
    })[2],
  ).toBe('dry Dry | Dry, no rain');
  expect(chips({ maximumPrecipitationProbability: 0.35 })[2]).toBe(
    'wet 35% chance of rain | 35% chance of rain !',
  );

  // The sky has its own chip (handoff v4): the rain slot says Dry whatever the sky.
  expect(
    chips({
      skyConditionDistanceFractions: {
        sunny: 1,
        sunnyIntervals: 0,
        cloudy: 0,
        overcast: 0,
        obscured: 0,
      },
    })[2],
  ).toBe('dry Dry | Dry, no rain');

  // Preference levels: rain never amber when they don't mind; a bare chance only above their rain limit.
  const leveled = (
    more: Partial<Conditions>,
    levels: Levels,
    prefs: Partial<Preferences> = {},
  ) => conditionChips({ ...calm, ...more }, undefined, prefs, levels)[2];
  const dontMind = { sunshine: 'nice', rain: 'dont-mind' } as const;
  expect(leveled({ precipitationSummary: 'rain' }, dontMind)?.warn).toBe(false);
  const preferDry = { sunshine: 'nice', rain: 'light-ok' } as const;
  expect(leveled({ precipitationSummary: 'rain' }, preferDry)?.warn).toBe(true);
  const chance = { maximumPrecipitationProbability: 0.3 };
  const limit = (p: number) => ({
    minimumStandards: { maximumPrecipitationProbability: p },
  });
  expect(leveled(chance, preferDry)?.warn).toBe(true);
  expect(leveled(chance, preferDry, limit(0.4))?.warn).toBe(false);
  expect(leveled(chance, preferDry, limit(0.2))?.warn).toBe(true);
});

test('sky chip (handoff v4, 18a): labels, the timeline in ride order and rounded legend shares', () => {
  const complete = { status: 'complete', unknownDistanceFraction: 0 } as const;
  const hour = (km: number, shares: Record<string, number> | null) => ({
    start: '',
    end: '',
    conditions: {
      ...conditions,
      distanceKm: km,
      skyConditionDistanceFractions: null,
      skyConditionShares: shares,
    },
  });
  const sky = (
    overall: Record<string, number> | null,
    hours: ReturnType<typeof hour>[] = [],
    assessed: Departure['sunshineAssessment'] = complete,
    sunshine?: Levels['sunshine'],
  ) =>
    skyChip(
      {
        ...departure('2026-10-17T08:00:00Z', 73),
        conditions: { ...conditions, skyConditionShares: overall },
        rideHours: hours,
        sunshineAssessment: assessed,
      },
      sunshine,
    );
  const brief = (k: ReturnType<typeof sky>) =>
    k &&
    `${k.icon} ${k.text}${k.partial ? ' (dashed)' : ''} | ${k.label} | ${k.segments
      ?.map((g) => `${g.kind} ${g.share.toFixed(2)}`)
      .join(
        ', ',
      )} | ${k.legend?.map((l) => `${l.name} ${l.share}`).join(', ')}`;

  // Horsham: sun for two hours, then intervals. One label for any mix; the order is the timeline's.
  expect(
    brief(
      sky({ sunny: 0.55, sunnyIntervals: 0.45 }, [
        hour(20, { sunny: 1 }),
        hour(20, { sunny: 0.75, sunnyIntervals: 0.25 }),
        hour(20, { sunnyIntervals: 1 }),
      ]),
    ),
  ).toBe(
    'sunCloud Sun and sunny intervals | Sky: sun and sunny intervals | sunny 0.58, sunnyIntervals 0.42 | Sunny ~55%, Sunny intervals ~45%',
  );
  // Richmond: sunny throughout.
  expect(
    brief(sky({ sunny: 1 }, [hour(20, { sunny: 1 }), hour(15, { sunny: 1 })])),
  ).toBe(
    'sun Sunny throughout | Sky: sunny throughout | sunny 1.00 | Sunny Throughout',
  );
  // A rounded 1 isn't throughout when a ride hour has intervals; never shortened to "Sunny".
  expect(
    sky({ sunny: 1 }, [
      hour(20, { sunny: 1 }),
      hour(20, { sunny: 0.99, sunnyIntervals: 0.01 }),
    ])?.text,
  ).toBe('Sun and sunny intervals');
  // Mostly intervals: under 10% sun.
  expect(sky({ sunny: 0.05, sunnyIntervals: 0.95 })?.text).toBe(
    'Sunny intervals',
  );
  // Neighbouring hours merge; an hour's mix carries on the last colour first.
  expect(
    sky({ sunny: 0.5, sunnyIntervals: 0.5 }, [
      hour(10, { sunnyIntervals: 1 }),
      hour(10, { sunny: 0.5, sunnyIntervals: 0.5 }),
      hour(10, { sunny: 1 }),
    ])?.segments?.map((g) => g.kind),
  ).toEqual(['sunnyIntervals', 'sunny']);

  // The forecast stops before the finish: dashed, with the gap last.
  const partial = { status: 'partial', unknownDistanceFraction: 0.3 } as const;
  expect(
    brief(
      sky(
        { sunny: 0.7, unknown: 0.3 },
        [hour(20, { sunny: 1 }), hour(20, { sunny: 0.4, unknown: 0.6 })],
        partial,
      ),
    ),
  ).toBe(
    'sun Sunny where forecast (dashed) | Sky: sunny where forecast | sunny 0.70, unknown 0.30 | Sunny ~70%, Data unavailable ~30%',
  );
  expect(
    sky({ sunny: 0.4, sunnyIntervals: 0.3, unknown: 0.3 }, [], partial)?.label,
  ).toBe('Sky: sun and sunny intervals where forecast');
  // Historical responses without explicit shares can still be rebuilt from their known hours.
  expect(
    brief(
      skyChip({
        ...departure('2026-10-17T08:00:00Z', 73),
        conditions: { ...conditions, skyConditionDistanceFractions: null },
        rideHours: [
          {
            ...hour(30, null),
            conditions: {
              ...conditions,
              distanceKm: 30,
              skyConditionDistanceFractions: {
                sunny: 1,
                sunnyIntervals: 0,
                cloudy: 0,
                overcast: 0,
                obscured: 0,
              },
            },
          },
          hour(10, null),
        ],
        sunshineAssessment: partial,
      }),
    ),
  ).toBe(
    'sun Sunny where forecast (dashed) | Sky: sunny where forecast | sunny 0.75, unknown 0.25 | Sunny ~75%, Data unavailable ~25%',
  );

  // Mostly cloud keeps its word, amber only when sunshine is Important; cloud on a sunny ride is a mix.
  expect(brief(sky({ sunnyIntervals: 0.3, cloudy: 0.3, overcast: 0.4 }))).toBe(
    'cloud Overcast | Sky: overcast on 70% of the route | undefined | undefined',
  );
  expect(sky({ cloudy: 1 }, [], complete, 'important')?.warn).toBe(true);
  expect(sky({ cloudy: 1 })?.warn).toBe(false);
  expect(sky({ obscured: 0.7, cloudy: 0.3 })?.text).toBe('Fog');
  expect(
    brief(sky({ sunny: 0.6, overcast: 0.4 }))?.endsWith(
      'Sunny ~60%, Cloud ~40%',
    ),
  ).toBe(true);
  expect(sky({ sunny: 0.6, overcast: 0.4 })?.text).toBe('Sun and cloud');

  // Hidden when sunshine isn't weighed or nothing is forecast.
  expect(sky({ sunny: 1 }, [], null)).toBeNull();
  expect(
    sky({ unknown: 1 }, [], {
      status: 'unavailable',
      unknownDistanceFraction: 1,
    }),
  ).toBeNull();
});

test("conditions read in the rider's units", () => {
  const us = regionUnits('en-US');
  const c = {
    temperatureC: { minimum: 9.6, maximum: 11.4 },
    averageWindSpeedKph: 15,
    averageTailwindKph: 2,
    averageHeadwindKph: 0,
    averageCrosswindKph: 15,
    maximumPrecipitationProbability: 0,
    windDistanceFractions: { headwind: 0.1, tailwind: 0.1, crosswind: 0.8 },
  } as Conditions;
  expect(
    conditionChips(c, us, {
      temperature: { comfortMinC: 10, comfortMaxC: 22 },
      wind: { comfortableHeadwindKph: 15, comfortableCrosswindKph: 5 },
    }).map((chip) => `${chip.text}${chip.warn ? ' !' : ''}`),
  ).toEqual(['50–52°F', '9 mph crosswind !', 'Dry']);
  // The 10 km/h threshold holds whatever the unit: 9 km/h is 6 mph, unnamed.
  expect(conditionChips({ ...c, averageWindSpeedKph: 9 }, us)[1]?.text).toBe(
    '6 mph',
  );
  expect(conditionsText(c, us)).toBe('50–52° · crosswind 9 mph · dry');
});
