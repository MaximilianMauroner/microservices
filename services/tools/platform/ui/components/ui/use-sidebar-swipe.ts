import * as React from "react"

/** Finger travel before a drag counts as a swipe instead of a tap or a scroll. */
const SLOP_PX = 8
/** A flick this fast decides the direction by itself, however far the panel moved. */
const FLICK_PX_PER_MS = 0.35
/** Only the last part of the drag counts as its speed, so a pause before letting go is not a flick. */
const VELOCITY_WINDOW_MS = 100

const OPEN_LAYER = '[role="dialog"][data-open],[role="alertdialog"][data-open],[role="menu"][data-open],[role="listbox"][data-open],dialog[open]'

/** Whether the panel ends open. `progress` is 0 when closed and 1 when open; `velocity` is positive towards open. */
export function settlesOpen(progress: number, velocity: number): boolean {
  if (Math.abs(velocity) >= FLICK_PX_PER_MS) return velocity > 0
  return progress > 0.5
}

/** Whether something under the finger uses a horizontal drag itself. `direction` is 1 for a drag to the right. */
export function ownsHorizontalDrag(target: Element, direction: 1 | -1): boolean {
  if (target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return true
  for (let element: Element | null = target; element; element = element.parentElement) {
    const style = getComputedStyle(element)
    // Sliders, charts and drag handles take horizontal drags from the browser this way.
    if (style.touchAction === "none" || style.touchAction === "pan-y") return true
    if (style.overflowX !== "auto" && style.overflowX !== "scroll") continue
    // A scrolled table or tab bar scrolls back first. At its start, the swipe is free for the sidebar.
    const canScroll = direction > 0 ? element.scrollLeft > 0 : element.scrollLeft + element.clientWidth < element.scrollWidth - 1
    if (canScroll) return true
  }
  return false
}

type Drag = {
  id: number
  startX: number
  startY: number
  wasOpen: boolean
  /** Unset until the finger has moved far enough to tell a swipe from a scroll. */
  originX?: number
  x: number
  samples: { x: number; time: number }[]
}

/**
 * Opens and closes the left phone sidebar with a horizontal swipe anywhere on the page. The panel follows the finger.
 * The swipe is not limited to the screen edge, because Android uses the edge for Back.
 */
export function useSidebarSwipe({ enabled, open, setOpen }: { enabled: boolean; open: boolean; setOpen: (open: boolean) => void }) {
  const panel = React.useRef<HTMLDivElement | null>(null)
  const overlay = React.useRef<HTMLDivElement | null>(null)
  const drag = React.useRef<Drag | null>(null)
  const openRef = React.useRef(open)

  const follow = React.useCallback(() => {
    const current = drag.current
    if (current?.originX === undefined || !panel.current) return
    const progress = dragProgress(current, panel.current.offsetWidth)
    place(panel.current, overlay.current, progress, false)
  }, [])

  // The panel mounts after the swipe has begun, so it takes the finger's position as soon as it exists.
  const panelRef = React.useCallback((node: HTMLDivElement | null) => { panel.current = node; follow() }, [follow])
  const overlayRef = React.useCallback((node: HTMLDivElement | null) => { overlay.current = node; follow() }, [follow])

  React.useLayoutEffect(() => {
    openRef.current = open
    // Reopened by the button while a swipe was still closing it.
    if (open && !drag.current) release(panel.current, overlay.current)
  }, [open])

  React.useEffect(() => {
    if (!enabled) return

    const start = (event: TouchEvent) => {
      if (event.touches.length > 1) return finish(true)
      const touch = event.touches[0]
      if (!touch || !(event.target instanceof Element)) return
      drag.current = { id: touch.identifier, startX: touch.clientX, startY: touch.clientY, wasOpen: openRef.current, x: touch.clientX, samples: [] }
    }

    const move = (event: TouchEvent) => {
      const current = drag.current
      const touch = current && Array.from(event.changedTouches).find((item) => item.identifier === current.id)
      if (!current || !touch) return
      if (current.originX === undefined) {
        const dx = touch.clientX - current.startX
        const dy = touch.clientY - current.startY
        if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP_PX) return
        const direction = dx > 0 ? 1 : -1
        const wanted = current.wasOpen ? -1 : 1
        if (Math.abs(dx) <= Math.abs(dy) || direction !== wanted || !event.cancelable || event.defaultPrevented || blocked(event.target as Element, direction, panel.current)) {
          drag.current = null
          return
        }
        // Counted from here, so the panel does not jump by the distance already moved.
        current.originX = touch.clientX
        if (!current.wasOpen) setOpen(true)
      }
      event.preventDefault()
      current.x = touch.clientX
      current.samples = [...current.samples.filter((sample) => event.timeStamp - sample.time <= VELOCITY_WINDOW_MS), { x: touch.clientX, time: event.timeStamp }]
      follow()
    }

    const finish = (cancelled: boolean, time = 0) => {
      const current = drag.current
      drag.current = null
      if (current?.originX === undefined) return
      const width = panel.current?.offsetWidth ?? 0
      const recent = current.samples.filter((sample) => time - sample.time <= VELOCITY_WINDOW_MS)
      const first = recent[0]
      const velocity = first && time > first.time ? (current.x - first.x) / (time - first.time) : 0
      const opens = cancelled ? current.wasOpen : settlesOpen(dragProgress(current, width), velocity)
      if (opens) {
        release(panel.current, overlay.current)
      } else {
        // Stays off screen until the closing sheet unmounts.
        if (panel.current) place(panel.current, overlay.current, 0, true)
        setOpen(false)
      }
    }

    const end = (event: TouchEvent) => {
      if (Array.from(event.changedTouches).some((touch) => touch.identifier === drag.current?.id)) finish(false, event.timeStamp)
    }
    const cancel = () => finish(true)

    document.addEventListener("touchstart", start, { passive: true })
    document.addEventListener("touchmove", move, { passive: false })
    document.addEventListener("touchend", end)
    document.addEventListener("touchcancel", cancel)
    return () => {
      finish(true)
      document.removeEventListener("touchstart", start)
      document.removeEventListener("touchmove", move)
      document.removeEventListener("touchend", end)
      document.removeEventListener("touchcancel", cancel)
    }
  }, [enabled, follow, setOpen])

  return { panelRef, overlayRef }
}

function dragProgress(drag: Drag, width: number): number {
  if (!width || drag.originX === undefined) return drag.wasOpen ? 1 : 0
  return Math.min(1, Math.max(0, (drag.wasOpen ? 1 : 0) + (drag.x - drag.originX) / width))
}

function blocked(target: Element, direction: 1 | -1, panel: Element | null): boolean {
  // Another dialog or menu is on top. The sidebar itself is also a dialog.
  if (Array.from(document.querySelectorAll(OPEN_LAYER)).some((layer) => layer !== panel)) return true
  if (window.getSelection()?.isCollapsed === false) return true
  return ownsHorizontalDrag(target, direction)
}

function place(panel: HTMLElement, overlay: HTMLElement | null, progress: number, animate: boolean) {
  const transition = animate ? "" : "none"
  panel.style.transition = transition
  panel.style.translate = `${(progress - 1) * 100}% 0`
  if (!overlay) return
  overlay.style.transition = transition
  overlay.style.opacity = String(progress)
}

/** Hands the panel back to its stylesheet, which moves it to the open position. */
function release(panel: HTMLElement | null, overlay: HTMLElement | null) {
  for (const element of [panel, overlay]) {
    element?.style.removeProperty("transition")
    element?.style.removeProperty("translate")
    element?.style.removeProperty("opacity")
  }
}
