// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

/**
 * Where Auth.js sends the browser after signing in or out. The home page "/" is prerendered, so Next.js serves a bare
 * "/" without running the middleware's role redirect: a person who just signed in saw the public lookup page as if
 * signed out. "/?from=auth" reaches the middleware, which sends a signed-in person to their role's home and shows the
 * public page to anyone else. Other targets keep the Auth.js default: same origin only, otherwise the base URL.
 */
export function signInRedirect(url: string, baseUrl: string): string {
  const base = new URL(baseUrl)
  let target: URL
  try {
    target = new URL(url, base)
  } catch {
    return baseUrl
  }
  if (target.origin !== base.origin) return baseUrl
  if (target.pathname === '/' && !target.search) return `${base.origin}/?from=auth`
  return target.toString()
}
