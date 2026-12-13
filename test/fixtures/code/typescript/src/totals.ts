import { areaOf, type Square } from "./shapes";

export function totalArea(squares: Square[]): number {
  return squares.reduce((sum, square) => sum + areaOf(square), 0);
}
