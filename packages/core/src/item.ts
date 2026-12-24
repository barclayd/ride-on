// The item at an index the caller knows is in range.
export const item = <T>(list: readonly T[], i: number) => list[i] as T;
