/** Letters for default bed codes: A, B, … Z, then plain numbers (a room never has that many). */
function suffix(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

/**
 * Default bed codes for a room: `<room>-A`, `<room>-B`, … (F2.1). `taken` are codes the room
 * already uses (or is about to), skipped so that adding beds continues the sequence.
 */
export function defaultBedCodes(
  roomNumber: string,
  count: number,
  taken: readonly string[] = [],
): string[] {
  const used = new Set(taken.map((code) => code.toLowerCase()));
  const codes: string[] = [];
  for (let index = 0; codes.length < count && index < 200; index += 1) {
    const code = `${roomNumber}-${suffix(index)}`;
    if (!used.has(code.toLowerCase())) codes.push(code);
  }
  return codes;
}
