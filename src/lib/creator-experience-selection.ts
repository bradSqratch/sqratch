/** Store only an authorized workspace selection, scoped to the current creator. */
export function creatorExperienceKey(userId: string) {
  return `sqratch:creator-experience:${userId}`;
}

export function selectCreatorExperience(
  ids: readonly string[],
  remembered: string | null,
  showPicker: boolean,
) {
  if (showPicker) return null;
  if (ids.length === 1) return ids[0];
  return remembered && ids.includes(remembered) ? remembered : null;
}
