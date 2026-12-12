import { useRef, useState } from 'react'
import { useAnimationFrame, useMotionValue } from 'motion/react'
import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import { ChromaticImage } from '@/components/ui/chromatic-image'
import FlipWordsDemo from './flip-words-demo'

const words = document.getElementById('words')!
const root = createRoot(document.getElementById('cover')!)
const toggle = document.querySelector<HTMLButtonElement>('#motion')!
const media = matchMedia('(prefers-reduced-motion: reduce)')
const alt = 'A lone tree rushes past a blue loch in the Scottish Highlands.'

function Landscape() {
  const [phase, setPhase] = useState(0)
  // Advance the caption on each half-turn, even as the camera loops.
  const cycle = useMotionValue(0)
  const previous = useRef(0)
  useAnimationFrame(time => {
    const elapsed = time - previous.current
    if (elapsed < 1000 / 30 - 1) return
    previous.current = time
    if (document.hidden || document.querySelector('dialog[open]')) return
    const position = cycle.get()
    const next = (position + Math.min(elapsed, 250) / 5000) % 2
    if (Math.floor(next) !== Math.floor(position)) setPhase(current => current + 1)
    cycle.set(next)
  })
  return <>
    {createPortal(<FlipWordsDemo index={phase} />, words)}
    <ChromaticImage src="/loch.png" alt={alt} className="exposure" zoom={0.13}
      cycle={cycle} tilt={0.035} chromaticShift={0.008} displacement={0.055} />
  </>
}

let enabled = true
try { enabled = localStorage.getItem('findme-motion') !== 'off' } catch {}
// The static HTML headline is the first paint and the no-script fallback.
words.replaceChildren()
function sync() {
  const active = enabled && !media.matches
  toggle.hidden = media.matches
  toggle.setAttribute('aria-pressed',String(active))
  toggle.lastElementChild!.textContent = active ? 'Motion on' : 'Motion off'
  root.render(active ? <Landscape /> : <>
    {createPortal('yourself.', words)}
    <img src="/loch.png" alt={alt} />
  </>)
}
toggle.onclick = () => {
  enabled = !enabled
  try { localStorage.setItem('findme-motion', enabled ? 'on' : 'off') } catch {}
  sync()
}
media.addEventListener('change',sync)
sync()
