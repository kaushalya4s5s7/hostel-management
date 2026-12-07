/**
 * Moves focus to an element that the current state change is about to render: the first invalid
 * field, a form's alert, the next step's input. The element is looked for on each animation
 * frame until it exists (about a third of a second at most): a single frame is not enough,
 * because React may commit a transition's update after the next frame.
 */
export function focusWhenReady(
  find: () => HTMLElement | null | undefined,
  frames: number = 20,
): void {
  const attempt = (left: number) => {
    requestAnimationFrame(() => {
      const element = find();
      if (element) element.focus();
      else if (left > 0) attempt(left - 1);
    });
  };
  attempt(frames);
}
