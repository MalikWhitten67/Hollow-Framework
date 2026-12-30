/** Word-boundary helpers shared by Hollow's editable text controls. */
function isWordCharacter(character: string | undefined): boolean {
  return character !== undefined && /[\p{L}\p{N}_]/u.test(character);
}
export function previousWordBoundary(text: string, position: number): number {
  let index = Math.max(0, Math.min(text.length, position));
  while (index > 0 && /\s/u.test(text[index - 1])) index--;
  if (index > 0 && isWordCharacter(text[index - 1])) {
    while (index > 0 && isWordCharacter(text[index - 1])) index--;
  } else {
    while (index > 0 && !/\s/u.test(text[index - 1]) && !isWordCharacter(text[index - 1])) index--;
  }
  return index;
}
export function nextWordBoundary(text: string, position: number): number {
  let index = Math.max(0, Math.min(text.length, position));
  if (index < text.length && isWordCharacter(text[index])) {
    while (index < text.length && isWordCharacter(text[index])) index++;
  } else {
    while (index < text.length && !/\s/u.test(text[index]) && !isWordCharacter(text[index])) index++;
  }
  while (index < text.length && /\s/u.test(text[index])) index++;
  return index;
}
