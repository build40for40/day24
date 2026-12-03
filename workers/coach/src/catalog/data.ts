import type { Exercise } from "../contract";
import { CONDITIONING } from "./conditioning";
import { MOBILITY } from "./mobility";
import { REHAB } from "./rehab";
import { STRENGTH } from "./strength";
import { TENNIS, TENNIS_GYM } from "./tennis";

export const CATALOGUE: readonly Exercise[] = [...STRENGTH, ...TENNIS_GYM, ...CONDITIONING, ...MOBILITY, ...REHAB, ...TENNIS];
