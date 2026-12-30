/** Draws an inline SVG icon into a 2D canvas as it stands on screen: its shapes and letters with their computed colors (15.1: a letter tile or a person's own icon in the still copy of the Favorites, components/sidebar/favoritesDisperse.ts). `x`, `y`, `width`: its box on the canvas, in canvas pixels. */
export function paintSvg(ctx: CanvasRenderingContext2D, svg: SVGSVGElement, x: number, y: number, width: number): void {
  const scale = width / (svg.width.baseVal.value || 16);
  for (const el of svg.querySelectorAll<SVGGraphicsElement>('path,rect,circle,ellipse,line,text')) {
    const at = el.getCTM(); if (!at) continue;
    const look = getComputedStyle(el);
    ctx.save();
    ctx.translate(x, y); ctx.scale(scale, scale); ctx.transform(at.a, at.b, at.c, at.d, at.e, at.f);
    if (el instanceof SVGTextElement) {
      ctx.font = `${look.fontWeight} ${look.fontSize} ${look.fontFamily}`; ctx.fillStyle = look.fill;
      ctx.textAlign = 'center'; ctx.textBaseline = el.getAttribute('dominant-baseline') === 'central' ? 'middle' : 'alphabetic';
      ctx.fillText(el.textContent ?? '', Number(el.getAttribute('x')), Number(el.getAttribute('y')));
    } else {
      const shape = pathOf(el);
      if (look.fill !== 'none') { ctx.fillStyle = look.fill; ctx.fill(shape); }
      if (look.stroke !== 'none') { ctx.strokeStyle = look.stroke; ctx.lineWidth = parseFloat(look.strokeWidth) || 1; ctx.lineCap = look.strokeLinecap as CanvasLineCap; ctx.lineJoin = look.strokeLinejoin as CanvasLineJoin; ctx.stroke(shape); }
    }
    ctx.restore();
  }
}

function pathOf(el: SVGGraphicsElement): Path2D {
  const n = (name: string) => parseFloat(el.getAttribute(name) ?? '') || 0, shape = new Path2D(el.tagName === 'path' ? el.getAttribute('d') ?? '' : undefined);
  if (el.tagName === 'rect') shape.roundRect(n('x'), n('y'), n('width'), n('height'), n('rx'));
  else if (el.tagName === 'circle') shape.arc(n('cx'), n('cy'), n('r'), 0, Math.PI * 2);
  else if (el.tagName === 'ellipse') shape.ellipse(n('cx'), n('cy'), n('rx'), n('ry'), 0, 0, Math.PI * 2);
  else if (el.tagName === 'line') { shape.moveTo(n('x1'), n('y1')); shape.lineTo(n('x2'), n('y2')); }
  return shape;
}
