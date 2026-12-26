'use client'

import {
  type AnyNode,
  emitter,
  type NodeEvent,
  sceneRegistry,
  usePascalI18n,
  useScene,
} from '@pascal-app/core'
import {
  filterSectionHits,
  requestViewerFrame,
  type SectionAxis,
  useViewer,
  worldBounds,
} from '@pascal-app/viewer'
import { FLOATING_ACTIVE, FLOATING_SURFACE } from '@pascal-app/viewer/ui'
import { Scissors } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Box3, type Object3D, Vector3 } from 'three'
import { useShallow } from 'zustand/react/shallow'
import { isEditableKeyboardTarget } from '../../lib/keyboard-pan'
import { cn } from '../../lib/utils'

/** How far the slider moves the plane either side of where the click put it. */
const SLIDER_RANGE = 10
/** A plan cut sits at the architectural cut height above the floor. */
const PLAN_CUT_HEIGHT = 1.2
/** A wall cut sits this far inside the wall's centre line, past its interior face. */
const WALL_CUT_INSET = 0.3

type SectionCut = { axis: SectionAxis; position: number; flipped: boolean }

const wallBox = new Box3()
const buildingBox = new Box3()
const size = new Vector3()
const centre = new Vector3()
const buildingCentre = new Vector3()

function ancestorOfType(node: AnyNode, type: AnyNode['type']): AnyNode | undefined {
  const { nodes } = useScene.getState()
  let current: AnyNode | undefined = node
  while (current) {
    if (current.type === type) return current
    current = current.parentId
      ? (nodes[current.parentId as keyof typeof nodes] as AnyNode)
      : undefined
  }
  return undefined
}

/**
 * A wall gives a vertical cut parallel to it, a little inside the building so the wall itself is
 * cut away and the interior shows; a slab gives a plan cut above it. Only world-axis planes exist,
 * so a wall's cut runs along the axis its footprint is thinnest on.
 */
export function sectionCutFor(node: AnyNode): SectionCut | null {
  const object = sceneRegistry.nodes.get(node.id)
  if (!object) return null
  worldBounds(object, wallBox)
  if (wallBox.isEmpty()) return null

  if (node.type === 'slab') {
    return { axis: 'y', position: wallBox.max.y + PLAN_CUT_HEIGHT, flipped: false }
  }
  if (node.type !== 'wall') return null

  wallBox.getSize(size)
  wallBox.getCenter(centre)
  const axis: SectionAxis = size.x < size.z ? 'x' : 'z'
  const host = ancestorOfType(node, 'building') ?? ancestorOfType(node, 'level')
  const hostObject = host ? sceneRegistry.nodes.get(host.id) : undefined
  if (hostObject) worldBounds(hostObject, buildingBox)
  const interiorCentre =
    hostObject && !buildingBox.isEmpty()
      ? buildingBox.getCenter(buildingCentre)[axis]
      : centre[axis]
  // The section keeps the negative side of the plane unless flipped: keep the side the building is on.
  const wallOnPositiveSide = centre[axis] >= interiorCentre
  const inset = Math.max(WALL_CUT_INSET, size[axis] / 2 + 0.05)
  return wallOnPositiveSide
    ? { axis, position: centre[axis] - inset, flipped: false }
    : { axis, position: centre[axis] + inset, flipped: true }
}

const isCuttable = (node: AnyNode | undefined) => node?.type === 'wall' || node?.type === 'slab'

/**
 * The nearest wall or floor under the pointer. The clicked node can be something over it (a
 * selected room's box, a door), so every hit the ray made is looked at, nearest first.
 */
function cutTarget(event: NodeEvent): AnyNode | undefined {
  const { nodes } = useScene.getState()
  const hits = filterSectionHits(event.nativeEvent.intersections ?? [], useViewer.getState())
  for (const hit of hits) {
    for (let object: Object3D | null = hit.object; object; object = object.parent) {
      const id = sceneRegistry.mountedId(object)
      const node = id ? (nodes[id as keyof typeof nodes] as AnyNode | undefined) : undefined
      if (isCuttable(node)) return node
    }
  }
  return isCuttable(event.node) ? event.node : undefined
}

export function SectionCutControl() {
  const i18n = usePascalI18n()
  const [armed, setArmed] = useState(false)
  const [origin, setOrigin] = useState(0)
  const { enabled, axis, position } = useViewer(
    useShallow((s) => ({
      enabled: s.sectionEnabled,
      axis: s.sectionAxis,
      position: s.sectionPosition,
    })),
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableKeyboardTarget(event.target)) return
      if (event.key === 'Escape' && armed) {
        setArmed(false)
        return
      }
      // Plain C belongs to point-and-ask; Alt+C is free.
      if (event.code !== 'KeyC' || !event.altKey) return
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.repeat) return
      event.preventDefault()
      setArmed((value) => !value)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [armed])

  useEffect(() => {
    if (!armed) return
    const onClick = (event: NodeEvent) => {
      const target = cutTarget(event)
      const cut = target && sectionCutFor(target)
      if (!cut) return
      useViewer.setState({
        sectionEnabled: true,
        sectionAxis: cut.axis,
        sectionPosition: cut.position,
        sectionFlipped: cut.flipped,
      })
      requestViewerFrame()
      setOrigin(cut.position)
      setArmed(false)
    }
    emitter.on('node:click', onClick)
    return () => emitter.off('node:click', onClick)
  }, [armed])

  const move = (value: number) => {
    useViewer.setState({ sectionPosition: value })
    requestViewerFrame()
  }
  const flip = () => {
    useViewer.setState((s) => ({ sectionFlipped: !s.sectionFlipped }))
    requestViewerFrame()
  }
  const remove = () => {
    useViewer.setState({ sectionEnabled: false })
    requestViewerFrame()
  }

  const button = 'rounded-[8px] px-2 py-1 text-sm hover:bg-foreground/10'
  return (
    <div
      className={cn(
        'pointer-events-auto absolute right-3 bottom-16 z-20 flex items-center gap-1 rounded-[12px] p-1',
        FLOATING_SURFACE,
      )}
    >
      <button
        aria-pressed={armed}
        className={cn(button, 'flex items-center gap-1', armed && FLOATING_ACTIVE)}
        onClick={() => setArmed((value) => !value)}
        title={i18n._({
          id: 'editor.sectionCut.armHint',
          message: 'Click a wall for a section, or a floor for a plan cut (Alt+C)',
        })}
        type="button"
      >
        <Scissors className="size-4" />
        {armed
          ? i18n._({ id: 'editor.sectionCut.pick', message: 'Click a wall or floor…' })
          : i18n._({ id: 'editor.sectionCut.cut', message: 'Cut' })}
      </button>
      {enabled && (
        <>
          <input
            aria-label={i18n._({ id: 'editor.sectionCut.position', message: 'Cut position' })}
            className="w-32 accent-foreground"
            max={origin + SLIDER_RANGE}
            min={origin - SLIDER_RANGE}
            onChange={(event) => move(Number(event.currentTarget.value))}
            step={0.05}
            type="range"
            value={position}
          />
          <output className="w-16 text-sm tabular-nums">
            {axis.toUpperCase()} {position.toFixed(2)} m
          </output>
          <button className={button} onClick={flip} type="button">
            {i18n._({ id: 'editor.sectionCut.flip', message: 'Flip' })}
          </button>
          <button className={button} onClick={remove} type="button">
            {i18n._({ id: 'editor.sectionCut.remove', message: 'Remove' })}
          </button>
        </>
      )}
    </div>
  )
}
