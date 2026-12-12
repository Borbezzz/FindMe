import { createRoot } from 'react-dom/client'
import { ChromaticImage } from '@/components/ui/chromatic-image'

const root = createRoot(document.getElementById('cover')!)
const toggle = document.querySelector<HTMLButtonElement>('#motion')!
const media = matchMedia('(prefers-reduced-motion: reduce)')
const alt = 'A lone tree rushes past a blue loch in the Scottish Highlands.'
function paint(active:boolean) {
  toggle.setAttribute('aria-pressed',String(active))
  toggle.lastElementChild!.textContent = active ? 'Motion on' : 'Motion off'
  root.render(active
    ? <ChromaticImage src="/loch.png" alt={alt} className="exposure" zoom={0.13}
        tilt={0.035} chromaticShift={0.012} displacement={0.055} />
    : <img src="/loch.png" alt={alt} />)
}
const sync = () => {
  toggle.hidden = media.matches || !document.createElement('canvas').getContext('webgl')
  paint(!toggle.hidden)
}
toggle.onclick = () => paint(toggle.getAttribute('aria-pressed') !== 'true')
media.addEventListener('change',sync)
sync()
