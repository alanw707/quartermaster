export interface Square {
  side: number;
}

export function areaOf(square: Square): number {
  return square.side * square.side;
}
