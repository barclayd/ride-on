import { haversineKm } from '../geo.ts';
import type { Cell, Coordinate } from '../ground/contracts.ts';
import { cellFor, ridingSections } from '../ground/spatial.ts';
import type { Route } from '../routes/model.ts';

export const MAX_CELLS = 24;
const distance = (a: Coordinate, b: Coordinate) =>
  haversineKm([a.latitude, a.longitude], [b.latitude, b.longitude]);

export type RoadSection = {
  fromM: number;
  toM: number;
  surface: string;
  cellId: string | null;
};

// Give each route a sample before refining the largest remaining gaps. No
// dependence on request order or which route won the weather comparison.
export const planRoadSamples = (routes: readonly Route[]) => {
  const segments = [...routes]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((route) => ({
      id: route.id,
      parts: ridingSections(route),
    }));
  const candidates = new Map<string, { cell: Cell; nearest: number }>();
  for (const { parts } of segments)
    for (const part of parts) {
      const cell = cellFor(part.coordinate);
      candidates.set(cell.id, { cell, nearest: Infinity });
    }
  const selected = new Map<string, Cell>();
  const add = (cell: Cell) => {
    selected.set(cell.id, cell);
    for (const item of candidates.values())
      item.nearest = Math.min(item.nearest, distance(cell, item.cell));
  };
  for (const { parts } of segments) {
    const middle = parts[Math.floor(parts.length / 2)];
    if (!middle) continue;
    const item = candidates.get(cellFor(middle.coordinate).id);
    if (item && item.nearest > 5) add(item.cell);
  }
  while (selected.size < MAX_CELLS) {
    let farthest: Cell | undefined;
    let gap = 5;
    for (const item of candidates.values())
      if (item.nearest > gap) {
        farthest = item.cell;
        gap = item.nearest;
      }
    if (!farthest) break;
    add(farthest);
  }
  const longHistory = new Set<string>();
  const sections = new Map<string, RoadSection[]>();
  for (const { id, parts } of segments) {
    sections.set(
      id,
      parts.map(({ coordinate, ...part }) => {
        let cellId: string | null = null;
        // Leave two km for the provider's returned grid point.
        let closest = 8;
        for (const cell of selected.values()) {
          const km = distance(coordinate, cell);
          if (km <= closest) {
            cellId = cell.id;
            closest = km;
          }
        }
        if (cellId && part.surface !== 'paved') longHistory.add(cellId);
        return { ...part, cellId };
      }),
    );
  }
  return {
    sections,
    cells: [...selected.values()].map((cell) => ({
      ...cell,
      longHistory: longHistory.has(cell.id),
    })),
  };
};
