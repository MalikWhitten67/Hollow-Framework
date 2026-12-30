import type { LayoutNode, CursorType } from "./layout";
import { getScrollY, computeScrollbar, getScrollContainerY, computeScrollContainerScrollbar } from "./scroll";

const CURSOR_CODES: Record<CursorType, number> = {
  default: 0, pointer: 1, text: 2, "ns-resize": 3, "ew-resize": 4, wait: 5, crosshair: 6,
};
let currentCursor: CursorType = "default";

function containsPoint(node: LayoutNode, x: number, y: number): boolean {
  return x >= node.x && x < node.x + node.width && y >= node.y && y < node.y + node.height;
}
type CursorClip={x:number;y:number;w:number;h:number};
function inside(clip:CursorClip|undefined,x:number,y:number):boolean{return !clip||(x>=clip.x&&x<clip.x+clip.w&&y>=clip.y&&y<clip.y+clip.h);}
function clips(node:LayoutNode):boolean{return node.overflow==="hidden"||node.overflow==="auto"||node.overflow==="scroll";}
function intersect(node:LayoutNode,screenY:number,clip?:CursorClip):CursorClip{
  const left=Math.max(clip?.x??node.x,node.x),top=Math.max(clip?.y??screenY,screenY);
  const right=Math.min((clip?.x??node.x)+(clip?.w??node.width),node.x+node.width);
  const bottom=Math.min((clip?.y??screenY)+(clip?.h??node.height),screenY+node.height);
  return{x:left,y:top,w:Math.max(0,right-left),h:Math.max(0,bottom-top)};
}
function findNestedScrollbarCursor(nodes:LayoutNode[],x:number,y:number,parentScrollY:number,clip?:CursorClip):CursorType|null{
  for(let i=nodes.length-1;i>=0;i--){
    const node=nodes[i],screenY=node.y-parentScrollY;if(!inside(clip,x,y))continue;
    if(node.visibility!=="hidden"&&node.scrollId&&(node.overflow==="auto"||node.overflow==="scroll")){
      const sb=computeScrollContainerScrollbar(node.scrollId,node.x,screenY,node.width,node.height,node.overflow==="scroll");
      if(sb.visible&&x>=sb.trackX&&x<sb.trackX+sb.trackW&&y>=sb.trackY&&y<sb.trackY+sb.trackH){
        return x>=sb.thumbX&&x<sb.thumbX+sb.thumbW&&y>=sb.thumbY&&y<sb.thumbY+sb.thumbH?"ns-resize":"pointer";
      }
    }
    const nextClip=clips(node)?intersect(node,screenY,clip):clip;
    const childOffset=parentScrollY+(node.scrollId?getScrollContainerY(node.scrollId):0);
    if(inside(nextClip,x,y)){const child=findNestedScrollbarCursor(node.children,x,y,childOffset,nextClip);if(child)return child;}
  }
  return null;
}
function findCursorNode(nodes:LayoutNode[],x:number,y:number,parentScrollY:number,clip?:CursorClip):LayoutNode|null{
  for(let i=nodes.length-1;i>=0;i--){
    const node=nodes[i],screenY=node.y-parentScrollY;if(!inside(clip,x,y))continue;
    const nextClip=clips(node)?intersect(node,screenY,clip):clip;
    const childOffset=parentScrollY+(node.scrollId?getScrollContainerY(node.scrollId):0);
    if(inside(nextClip,x,y)){const child=findCursorNode(node.children,x,y,childOffset,nextClip);if(child)return child;}
    if(node.visibility!=="hidden"&&containsPoint({...node,y:screenY},x,y))return node;
  }
  return null;
}
export function computeCursor(layout: LayoutNode[], mouseX: number, mouseY: number, cw: number, ch: number): CursorType {
  const sb = computeScrollbar(cw, ch);
  if (sb.visible) {
    const onTrack = mouseX >= sb.trackX && mouseX < sb.trackX + sb.trackW &&
      mouseY >= sb.trackY && mouseY < sb.trackY + sb.trackH;
    const onThumb = mouseX >= sb.thumbX && mouseX < sb.thumbX + sb.thumbW &&
      mouseY >= sb.thumbY && mouseY < sb.thumbY + sb.thumbH;
    if (onThumb) return "ns-resize";
    if (onTrack) return "pointer";
  }
  const nestedScrollbar=findNestedScrollbarCursor(layout,mouseX,mouseY,getScrollY());
  if(nestedScrollbar)return nestedScrollbar;
  const node = findCursorNode(layout, mouseX, mouseY, getScrollY());
  if (node?.cursor) return node.cursor;
  if (node?.onClick) return "pointer";
  return "default";
}
export function updateCursor(layout: LayoutNode[], mouseX: number, mouseY: number, cw: number, ch: number): boolean {
  const next = computeCursor(layout, mouseX, mouseY, cw, ch);
  if (next === currentCursor) return false;
  currentCursor = next;
  return true;
}
export function cursorCode(c: CursorType): number { return CURSOR_CODES[c] ?? 0; }
