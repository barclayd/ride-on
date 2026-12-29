// Shared wire format for the optimized JS control, Rust/Wasm and native Rust.
// Only used with the benchmark's complete hourly Apple forecasts.
import { temperatureComfort } from '../../api/src/recommendations/temperature-comfort.ts';
import { windExposure } from '../../api/src/recommendations/wind-comfort.ts';

const HOUR = 3600000;
const TOTALS = 13;
const HEADER = 17;
const LEG = 7;
const SAMPLE = 8;
let scratch = new Float64Array();

function reading(value) {
  if (!Number.isFinite(value)) throw Error('Incomplete hourly benchmark data');
  return value;
}

// Pack a site once per route-day. Read the literal hour through the current
// prepared series to retain provider units and descriptor selection.
export function batch(plan, sections, preferences, wasm) {
  const departures = plan.departures;
  const origin = Math.floor(departures[0] / HOUR) * HOUR;
  const hours =
    Math.ceil((departures.at(-1) + plan.durationMs - origin) / HOUR) + 1;
  const { temperature: temp, wind, sunshine, weights: w } = preferences;
  if (
    !departures.length ||
    !sections.length ||
    temp.seasonalTolerance !== 'none'
  )
    throw Error('Unsupported benchmark policy');
  const sites = new Map();
  for (const section of sections) {
    if (section.issue || section.excluded.length)
      throw Error('Invalid benchmark coverage');
    if (!sites.has(section.weather)) sites.set(section.weather, sites.size);
  }
  const words =
    HEADER +
    departures.length +
    sections.length * LEG +
    sites.size * hours * SAMPLE;
  const capacity = words + departures.length * TOTALS;
  let buf;
  if (wasm) {
    const ptr = wasm.reserve(capacity);
    buf = new Float64Array(wasm.memory.buffer, ptr, capacity);
  } else {
    if (scratch.length < capacity) scratch = new Float64Array(capacity);
    buf = scratch.subarray(0, capacity);
  }
  buf.set([
    departures.length,
    sections.length,
    hours,
    origin,
    w.temperature,
    w.wind,
    w.dryness,
    w.clearSkies,
    w.sunshine,
    temp.comfortMinC,
    temp.comfortMaxC,
    Number(temp.coldSensitivity === 'high'),
    sunshine.sunnyIntervalsComfort,
    wind.comfortableHeadwindKph,
    wind.comfortableCrosswindKph,
    wind.comfortableGustKph,
    wind.crosswindSensitivity,
  ]);
  buf.set(departures, HEADER);
  let i = HEADER + departures.length;
  for (const { leg, weather, start, midpoint, end } of sections) {
    buf[i++] = sites.get(weather);
    buf[i++] = start;
    buf[i++] = midpoint;
    buf[i++] = end;
    buf[i++] = leg.toM - leg.fromM;
    const angle = (leg.bearingDegrees * Math.PI) / 180;
    buf[i++] = Math.cos(angle);
    buf[i++] = Math.sin(angle);
  }
  for (const site of sites.keys()) {
    for (let h = 0; h < hours; h++) {
      const at = origin + h * HOUR;
      buf[i++] = reading(site.temperature.at(at));
      const speed = reading(site.speed(at)) * 3.6;
      const angle = (reading(site.direction(at)) * Math.PI) / 180;
      buf[i++] = speed * Math.cos(angle);
      buf[i++] = speed * Math.sin(angle);
      buf[i++] = reading(site.gust(at)) * 3.6;
      buf[i++] = reading(site.rate(at));
      buf[i++] = reading(site.probability(at));
      buf[i++] = w.clearSkies ? reading(site.cloud(at)) : 0;
      buf[i++] = w.sunshine ? reading(site.sky(at)) : 0;
    }
  }
  if (i !== words) throw Error('Unexpected batch layout');
  const start = performance.now();
  if (wasm) wasm.run(words);
  else packedJs(buf, words, preferences);
  const stats = globalThis.stats;
  stats.kernel += performance.now() - start;
  stats.bytes += words * 8;
  if (stats.verify)
    stats.batches.push({
      input: Array.from(buf.subarray(0, words)),
      output: Array.from(buf.subarray(words)),
    });
  return (index) =>
    buf.subarray(words + index * TOTALS, words + (index + 1) * TOTALS);
}

const clamp = (x) => Math.min(1, Math.max(0, x));
function temperature(data, base, at, hour) {
  const i = base + hour * SAMPLE;
  const a = data[i];
  const offset = at - hour * HOUR;
  return offset === 0 ? a : a + ((data[i + SAMPLE] - a) * offset) / HOUR;
}

// Hold layout and lookup strategy constant. Reuse the API's JS comfort
// functions and the same order of accumulation as the production loop.
function packedJs(data, output, preferences) {
  const [count, legs, hours, origin, t, w, d, c, s, , , , intervals] = data;
  const total = t + w + d + c + s;
  const geometry = HEADER + count;
  const sites = geometry + legs * LEG;
  for (let n = 0; n < count; n++) {
    const departure = data[HEADER + n];
    let low = Infinity,
      peak = -Infinity,
      maxGust = 0,
      maxRate = 0,
      maxChance = 0;
    let nonwind = 0,
      worst = Infinity,
      exposure = 0,
      cold = 0,
      assist = 0;
    let aligned = 0,
      opposed = 0,
      distance = 0;
    let prevHead, prevCross, prevGust, wind;
    for (let j = geometry; j < sites; j += LEG) {
      const base = sites + data[j] * hours * SAMPLE;
      const a = departure + data[j + 1] - origin;
      const at = departure + data[j + 2] - origin;
      const b = departure + data[j + 3] - origin;
      const length = data[j + 4],
        cos = data[j + 5],
        sin = data[j + 6];
      const left = Math.floor(a / HOUR),
        i = Math.floor(at / HOUR),
        right = Math.floor(b / HOUR);
      const first = temperature(data, base, a, left),
        last = temperature(data, base, b, right);
      low = Math.min(low, first, last);
      peak = Math.max(peak, first, last);
      for (let k = left + 1; k <= right; k++) {
        const knot = data[base + k * SAMPLE];
        low = Math.min(low, knot);
        peak = Math.max(peak, knot);
      }
      const period = base + i * SAMPLE;
      const nearest = period + (at - i * HOUR > HOUR / 2 ? SAMPLE : 0);
      const north = data[nearest + 1],
        east = data[nearest + 2],
        sky = data[nearest + 7];
      const gust = data[period + 3],
        rate = data[period + 4],
        chance = data[period + 5],
        cloud = data[period + 6];
      const head = north * cos + east * sin;
      const cross = Math.abs(east * cos - north * sin);
      if (head !== prevHead || cross !== prevCross || gust !== prevGust) {
        prevHead = head;
        prevCross = cross;
        prevGust = gust;
        wind = windExposure(head, cross, gust, preferences.wind);
      }
      const thermal = temperatureComfort(
        temperature(data, base, at, i),
        preferences.temperature,
        null,
      );
      const dry = 1 - clamp(0.8 * chance + 0.2 * clamp(rate / 2));
      const sun = sky === 1 ? 1 : sky === 2 ? intervals : 0;
      const value =
        (t * thermal.blendComfort + d * dry + c * (1 - cloud) + s * sun) /
        total;
      maxGust = Math.max(maxGust, gust);
      maxRate = Math.max(maxRate, rate);
      maxChance = Math.max(maxChance, chance);
      nonwind += value * length;
      worst = Math.min(worst, value);
      exposure += wind.comfort * length;
      cold += thermal.coldPenalty * length;
      assist += wind.assistance * length;
      aligned += length * clamp((wind.assistance * 8) / 3);
      opposed += length * clamp((head - 5) / 8);
      distance += length;
    }
    data.set(
      [
        low,
        peak,
        maxGust,
        maxRate,
        maxChance,
        nonwind,
        worst,
        exposure,
        cold,
        assist,
        aligned,
        opposed,
        distance,
      ],
      output + n * TOTALS,
    );
  }
}
