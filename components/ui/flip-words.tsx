"use client"
// Aceternity Flip Words. Keep Newsreader's kerning inside each word.
import { useEffect, useState } from "react"
import { AnimatePresence, motion } from "motion/react"

export function FlipWords({ words, duration = 3000, onChange }: {
  words: readonly string[]
  duration?: number
  onChange?: (index: number) => void
}) {
  const [index, setIndex] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden && !document.querySelector("dialog[open]")) {
        setIndex(current => (current + 1) % words.length)
      }
    }, duration)
    return () => window.clearInterval(timer)
  }, [words, duration])

  useEffect(() => { onChange?.(index) }, [onChange, index])
  const phrase = words[index]
  return (
    <AnimatePresence initial={false}>
      <motion.span
        key={phrase}
        className="phrase"
        initial={{ opacity: 0, y: "0.29em", filter: "blur(9px)" }}
        animate={{ opacity: 1, y: "0em", filter: "blur(0px)" }}
        transition={{ duration: 0.64, delay: 0.18, ease: [0.18, 0.68, 0.2, 1] }}
        exit={{ opacity: 0, y: "-0.25em", filter: "blur(10px)", transition: {duration: 0.38} }}
      >
        {phrase.split(" ").map((word, i) => (
          <motion.span key={word}
            initial={{ y: "0.14em" }}
            animate={{ y: "0em" }}
            transition={{ duration: 0.7, delay: 0.15 + i * 0.08, ease: "easeOut" }}
          >{i > 0 ? " " : ""}{word}</motion.span>
        ))}
      </motion.span>
    </AnimatePresence>
  )
}
