import { FlipWords } from "@/components/ui/flip-words"

const phrases = ["yourself.", "your shot.", "your frame."]

export default function FlipWordsDemo({ index }: { index: number }) {
  return <FlipWords words={phrases} index={index % phrases.length} />
}
