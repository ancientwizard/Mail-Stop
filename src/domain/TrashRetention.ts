export const trashRetentionWeekOptions = [0, 2, 4, 6, 8] as const
export type TrashRetentionWeeks = typeof trashRetentionWeekOptions[number]

const millisecondsPerWeek = 7 * 24 * 60 * 60 * 1000

export function isTrashRetentionWeeks(value: unknown): value is TrashRetentionWeeks {
  return typeof value === 'number'
    && trashRetentionWeekOptions.some((weeks) => weeks === value)
}

export function isPastTrashRetention(
  receivedAt: string | null,
  retentionWeeks: number,
  now = Date.now()
): boolean {
  if (!receivedAt) return false
  const timestamp = Date.parse(receivedAt)
  return Number.isFinite(timestamp)
    && timestamp <= now - retentionWeeks * millisecondsPerWeek
}
