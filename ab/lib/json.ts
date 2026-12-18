// Validate the fields consumed from transcripts and saved results, retaining extra fields.
export type Guard<T> = (value: unknown) => value is T
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
export const string = (value: unknown): value is string => typeof value === "string"
export const number = (value: unknown): value is number => typeof value === "number"
export const boolean = (value: unknown): value is boolean => typeof value === "boolean"
export const nullable =
  <T>(guard: Guard<T>) =>
  (value: unknown): value is T | null =>
    value === null || guard(value)
export const optional =
  <T>(guard: Guard<T>) =>
  (value: unknown): value is T | undefined =>
    value === undefined || guard(value)
export const array =
  <T>(guard: Guard<T>) =>
  (value: unknown): value is T[] =>
    Array.isArray(value) && value.every(guard)
export const record =
  <T>(guard: Guard<T>) =>
  (value: unknown): value is Record<string, T> =>
    isRecord(value) && Object.values(value).every(guard)
export type Guarded<G> = G extends Guard<infer T> ? T : never
export function shape<S extends Record<string, Guard<unknown>>>(fields: S) {
  return (value: unknown): value is { [K in keyof S]: Guarded<S[K]> } =>
    isRecord(value) && Object.entries(fields).every(([key, guard]) => guard(value[key]))
}
export function checked<T>(value: unknown, guard: Guard<T>, source: string): T {
  if (!guard(value)) throw new TypeError(`Unexpected data in ${source}`)
  return value
}
export const objectFields = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {})
export const objects = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : []
export const textField = (value: unknown) => (string(value) ? value : null)
export const numericField = (value: unknown) => (number(value) ? value : null)
