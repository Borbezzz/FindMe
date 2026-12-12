import {findCandidates} from './match.js'

// Fixed executable, with input over stdin, never shell arguments or env. This
// file runs only in the disposable sandbox. No debug output or payload files.
try {
  const chunks = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > 12 * 1024 * 1024) throw new Error('input_too_large')
    chunks.push(chunk)
  }
  const result = await findCandidates(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  chunks.length = 0
  process.stdout.write(JSON.stringify(result))
} catch {
  process.stderr.write('match_failed')
  process.exitCode = 1
}
