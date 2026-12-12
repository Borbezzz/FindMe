"use client"
// Aceternity Flip Words. Keep Newsreader's kerning inside each word.
import { AnimatePresence, motion } from "motion/react"

export function FlipWords({ words, index }: {
  words: readonly string[]
  index: number
}) {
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
