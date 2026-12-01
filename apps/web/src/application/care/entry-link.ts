// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

import { telegramBotUsername } from '@/application/telegram/telegram-config'
import { PostgresCareRequestRepository } from '@/infrastructure/db/agent/PostgresCareRequestRepository'
import { logger } from '@/lib/logger'

const BOT_RE = /^[A-Za-z0-9_]{3,64}$/
const HTX_RE = /^[A-Z0-9_-]{1,20}$/

/**
 * The "Hỏi HTX qua Telegram" link of a public page: the bot's deep link, or null when the cooperative has care off, the bot is not
 * configured, or the lookup fails (a page never fails over a button). Only the public bot name is read, never the token.
 */
export async function careEntryLink(htxCode: string): Promise<string | null> {
  const bot = telegramBotUsername()
  if (!bot || !BOT_RE.test(bot) || !HTX_RE.test(htxCode)) return null
  try {
    return (await new PostgresCareRequestRepository().isCareEnabled(htxCode)) ? `https://t.me/${bot}?start=shop_${htxCode}` : null
  } catch (err) {
    logger.error('Care: could not read the care switch for the entry link', { htxCode, err })
    return null
  }
}
