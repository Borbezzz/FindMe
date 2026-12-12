import { FlipWords } from "@/components/ui/flip-words"

const phrases = ["yourself.", "your shot."]

export default function FlipWordsDemo({ index }: { index: number }) {
  return <FlipWords words={phrases} index={index} />
}
