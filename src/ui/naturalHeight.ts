/**
 * A popup's natural content height: what it would stand at in a box with all the room it wants. The popup's own body is read as it always was (`data-measuring` lets a style sheet lay it out unconstrained for the read).
 * A region folded inside it (a ScrollRegion that scrolls only some of the content, `data-fold`: the new-workspace form's fields between its preview and its buttons) is shorter than its content in a short popup, so what it holds back
 * is added. The answer is then the same whatever the box's height is: a measure that answered with the box's own height would keep the popup from ever being placed for what it needs. The region is not laid out again to be read, so
 * where the person has scrolled it stays.
 */
export function naturalContentHeight(content: HTMLElement): number {
  content.dataset.measuring = '';
  let height = content.scrollHeight;
  for (const folded of content.querySelectorAll<HTMLElement>('[data-fold]')) {
    const scroller = folded.parentElement;
    if (scroller) height += Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  }
  delete content.dataset.measuring;
  return height;
}
