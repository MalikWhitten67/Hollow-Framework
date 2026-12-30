import type { LayoutNode } from "./layout";
import { computeScrollbar, getMaxScroll, getScrollY, setScrollY, computeScrollContainerScrollbar, getScrollContainerY, getScrollContainerMax, setScrollContainerY } from "./scroll";

let dragging = false;
let dragStartMouseY = 0;
let dragStartScrollY = 0;

export function isDragging(): boolean { return dragging; }
export function isThumbActive(): boolean { return dragging || draggingContainerId !== null; }
 
let pendingDrag = false; 
let pendingClickY = 0;
let draggingContainerId: string | null = null;
let pendingContainerId: string | null = null;
let containerDragStartY = 0;
let containerDragStartScrollY = 0;
let containerDragTravel = 0;
let containerDragMax = 0;

const DRAG_THRESHOLD = 3;  // pixels of movement before drag engages

export function handleScrollbarMouseDown(mouseX: number, mouseY: number, viewportW: number, viewportH: number): boolean {
  const sb = computeScrollbar(viewportW, viewportH);
  if (!sb.visible) return false;

  const onTrack =
    mouseX >= sb.trackX && mouseX < sb.trackX + sb.trackW &&
    mouseY >= sb.trackY && mouseY < sb.trackY + sb.trackH;
  if (!onTrack) return false;

  const onThumb = mouseY >= sb.thumbY && mouseY < sb.thumbY + sb.thumbH;

  if (onThumb) {
    // Don't commit to drag yet — wait for movement.
    pendingDrag = true;
    pendingClickY = mouseY;
    dragStartScrollY = getScrollY();
    return true;
  }

  // Track click: page up/down
  const page = viewportH * 0.9;
  if (mouseY < sb.thumbY) setScrollY(getScrollY() - page);
  else setScrollY(getScrollY() + page);
  return true;
}

export function handleScrollbarMouseMove(mouseY: number, viewportH: number): boolean {
  // Transition from pending to active drag once moved past threshold
  if (pendingDrag && !dragging) {
    if (Math.abs(mouseY - pendingClickY) < DRAG_THRESHOLD) return false;
    dragging = true;
    pendingDrag = false;
    dragStartMouseY = pendingClickY;
  }

  if (!dragging) return false;

  const sb = computeScrollbar(1, viewportH);
  const travel = Math.max(0, sb.trackH - sb.thumbH);
  if (travel <= 0) return false;

  const deltaMouse = mouseY - dragStartMouseY;
  const max = getMaxScroll();
  const deltaScroll = (deltaMouse / travel) * max;

  setScrollY(dragStartScrollY + deltaScroll);
  return true;
}

export function handleMouseUp() {
  dragging = false;
  pendingDrag = false;
  draggingContainerId = null;
  pendingContainerId = null;
}

function clips(node: LayoutNode): boolean {
  return node.overflow === "hidden" || node.overflow === "auto" || node.overflow === "scroll";
}
function pointInRect(x: number,y: number,r:{x:number;y:number;w:number;h:number}):boolean {
  return x>=r.x&&x<r.x+r.w&&y>=r.y&&y<r.y+r.h;
}
function findNestedScrollbar(
  nodes:LayoutNode[],mouseX:number,mouseY:number,parentScrollY:number,clip?:{x:number;y:number;w:number;h:number}
):boolean {
  for(let i=nodes.length-1;i>=0;i--){
    const node=nodes[i],screenY=node.y-parentScrollY;
    if(clip&&!pointInRect(mouseX,mouseY,clip))continue;
    const nextClip=clips(node)?(()=>{const left=Math.max(clip?.x??node.x,node.x),top=Math.max(clip?.y??screenY,screenY),right=Math.min((clip?.x??node.x)+(clip?.w??node.width),node.x+node.width),bottom=Math.min((clip?.y??screenY)+(clip?.h??node.height),screenY+node.height);return{x:left,y:top,w:Math.max(0,right-left),h:Math.max(0,bottom-top)}})():clip;
    if(node.visibility!=="hidden"&&node.scrollId&&(node.overflow==="auto"||node.overflow==="scroll")){
      const sb=computeScrollContainerScrollbar(node.scrollId,node.x,screenY,node.width,node.height,node.overflow==="scroll");
      const track={x:sb.trackX,y:sb.trackY,w:sb.trackW,h:sb.trackH};
      if(sb.visible&&pointInRect(mouseX,mouseY,track)){
        const onThumb=pointInRect(mouseX,mouseY,{x:sb.thumbX,y:sb.thumbY,w:sb.thumbW,h:sb.thumbH});
        if(onThumb){pendingContainerId=node.scrollId;pendingClickY=mouseY;containerDragStartScrollY=getScrollContainerY(node.scrollId);containerDragTravel=Math.max(0,sb.trackH-sb.thumbH);containerDragMax=getScrollContainerMax(node.scrollId);return true;}
        const page=node.height*0.9;setScrollContainerY(node.scrollId,getScrollContainerY(node.scrollId)+(mouseY<sb.thumbY?-page:page));return true;
      }
    }
    const childScrollY=parentScrollY+(node.scrollId?getScrollContainerY(node.scrollId):0);
    if(!nextClip||pointInRect(mouseX,mouseY,nextClip))if(findNestedScrollbar(node.children,mouseX,mouseY,childScrollY,nextClip))return true;
  }
  return false;
}
export function handleNestedScrollbarMouseDown(nodes:LayoutNode[],mouseX:number,mouseY:number):boolean {
  return findNestedScrollbar(nodes,mouseX,mouseY,getScrollY());
}
export function handleNestedScrollbarMouseMove(mouseY:number):boolean {
  if(pendingContainerId&&!draggingContainerId){
    if(Math.abs(mouseY-pendingClickY)<DRAG_THRESHOLD)return false;
    draggingContainerId=pendingContainerId;pendingContainerId=null;containerDragStartY=pendingClickY;
  }
  if(!draggingContainerId)return false;
  if(containerDragTravel<=0||containerDragMax<=0)return false;
  const delta=(mouseY-containerDragStartY)/containerDragTravel*containerDragMax;
  setScrollContainerY(draggingContainerId,containerDragStartScrollY+delta);
  return true;
}

 