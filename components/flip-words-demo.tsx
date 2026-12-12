import { FlipWords } from "@/components/ui/flip-words"

const phrases = ["yourself.", "the light.", "your shot."]

export default function FlipWordsDemo({ onChange }: { onChange: (index: number) => void }) {
  return <FlipWords words={phrases} duration={4300} onChange={onChange} />
}
