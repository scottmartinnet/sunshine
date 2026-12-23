export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Material Web slider (md-slider): numeric value, min, max. */
export type Slider = HTMLElement & { value: number; min: number; max: number; step: number };
