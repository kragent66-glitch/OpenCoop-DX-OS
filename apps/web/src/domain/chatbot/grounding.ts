// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/** A model's <think> block, closed or left open at the end of the text. */
export function stripThinkBlocks(raw: string): string {
  return raw.replace(/<think>[\s\S]*?(<\/think>|$)/gi, '').trim()
}

/** One number in a canonical form: "24.000" is 24000, "30,0" is 30, "142,5" stays 142.5, "02" is 2. */
function canonical(token: string): string {
  const decimal = token.match(/^(.*\d)[.,](\d{1,2})$/)
  const whole = (decimal ? decimal[1] : token).replace(/[.,]/g, '').replace(/^0+(?=\d)/, '')
  const fraction = decimal ? decimal[2].replace(/0+$/, '') : ''
  return fraction ? `${whole}.${fraction}` : whole
}

const numbersIn = (text: string) => new Set((text.match(/\d+(?:[.,]\d+)*/g) ?? []).map(canonical))

/**
 * Keeps the sentences whose numbers all appear in the allowed text (the snapshot and the user's question);
 * a sentence with an invented number is dropped. With nothing left the deterministic summary answers.
 */
export function sanitizeGroundedReply(
  raw: string, snapshotText: string, fallbackSummaryVi: string, userMessage = '',
): { reply: string; strippedUnverifiedSentences: number } {
  const allowed = numbersIn(`${snapshotText}\n${userMessage}`)
  const sentences = stripThinkBlocks(raw).split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean)
  const kept = sentences.filter(s => Array.from(numbersIn(s.replace(/^\d+[.)]\s+/, ''))).every(n => allowed.has(n)))
  if (kept.length === 0) return { reply: fallbackSummaryVi, strippedUnverifiedSentences: 0 }
  return { reply: kept.join('\n'), strippedUnverifiedSentences: sentences.length - kept.length }
}
