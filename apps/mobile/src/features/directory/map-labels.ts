/**
 * Name pills on the Territory Map. Zoomed far out they would pile on top of each other, so past this span only the
 * colour-coded pin heads are drawn (the selected pin keeps its name). Small territories always show every name.
 */
export const NAME_LABEL_MAX_LATITUDE_DELTA = 0.05;
export const NAME_LABEL_ALWAYS_MAX_PINS = 20;

export function showNameLabels(latitudeDelta: number, pinCount: number): boolean {
  return pinCount <= NAME_LABEL_ALWAYS_MAX_PINS || latitudeDelta <= NAME_LABEL_MAX_LATITUDE_DELTA;
}

/** `City Care Hospital · 3` for a Main Gate shared by several doctors, else the entity name. */
export const mapPinLabel = (pin: { title: string; doctorCount: number }): string => (pin.doctorCount > 1 ? `${pin.title} · ${pin.doctorCount}` : pin.title);
