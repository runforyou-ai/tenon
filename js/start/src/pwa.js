// 轻量 PWA 插件（@tenon/start/vite 的一部分）：构建与开发时按挂载路径（base）生成 manifest.webmanifest
// 和不拦截缓存的极简 sw.js，并向前端注入清单、Service Worker、作用域与主题色环境变量。
// 用 JavaScript 编写，原因同 vite.js。类型见 pwa.d.ts。

/** Service Worker 点击通知后向已打开页面发送路由跳转消息的事件名。 */
export const PWA_NAVIGATE_EVENT = "tenon:navigate"

const MANIFEST_FILE = "manifest.webmanifest"
const SW_FILE = "sw.js"

/**
 * 把图标、start_url 等路径解析为相对于站点根路径的地址：已经是绝对 URL 或以 / 开头时保持不变，
 * 其余相对路径拼到前缀 prefix（以 / 结尾）之后。
 *
 * @param {string} value
 * @param {string} prefix
 * @returns {string}
 */
function resolveBasePath(value, prefix) {
  if (/^https?:\/\//i.test(value) || value.startsWith("/")) {
    return value
  }
  const clean = value.replace(/^\.\//, "").replace(/^\/+/, "")
  return `${prefix}${clean}`
}

/**
 * 按文件扩展名推导常见 PWA 图标的 MIME 类型。
 *
 * @param {string} src
 * @returns {string | undefined}
 */
function inferIconType(src) {
  const path = src.split(/[?#]/, 1)[0].toLowerCase()
  if (path.endsWith(".png")) return "image/png"
  if (path.endsWith(".svg")) return "image/svg+xml"
  if (path.endsWith(".webp")) return "image/webp"
  return undefined
}

/**
 * 判断图标是否适合作为 iOS 主屏图标（非纯 maskable 的 PNG）。
 *
 * @param {{ src: string, sizes?: string, type?: string, purpose?: string }} icon
 * @returns {boolean}
 */
function isAppleIconCandidate(icon) {
  const path = icon.src.split(/[?#]/, 1)[0].toLowerCase()
  const isPng = icon.type === "image/png" || path.endsWith(".png")
  if (!isPng) return false
  if (!icon.purpose) return true
  return icon.purpose.split(/\s+/).includes("any")
}

/**
 * 从配置中挑选 iOS apple-touch-icon：显式传入时直接解析，否则按 180x180、192x192、首个通用 PNG 顺序回退。
 *
 * @param {string | undefined} explicit
 * @param {{ src: string, sizes?: string, type?: string, purpose?: string }[]} icons
 * @param {string} prefix
 * @returns {string}
 */
function pickAppleTouchIcon(explicit, icons, prefix) {
  if (explicit) return resolveBasePath(explicit, prefix)
  const candidates = icons.filter(isAppleIconCandidate)
  const pick =
    candidates.find((icon) => icon.sizes?.split(/\s+/).includes("180x180")) ??
    candidates.find((icon) => icon.sizes?.split(/\s+/).includes("192x192")) ??
    candidates[0]
  return pick?.src ?? ""
}

/**
 * 对插入内联 HTML 的纯文本进行实体转义。
 *
 * @param {string} value
 * @returns {string}
 */
function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

/**
 * 构建用于浏览器导航请求失败时的自包含离线兜底 HTML，零外部资源与内联脚本以通过严格 CSP。
 *
 * @param {{ offlineFallback?: boolean | import("./pwa").PwaOfflineFallbackOptions; name?: string; lang?: string }} [options]
 * @returns {string}
 */
function buildOfflineHtml(options) {
  const cfg = typeof options?.offlineFallback === "object" && options.offlineFallback ? options.offlineFallback : {}
  const lang = options?.lang || "zh-CN"
  const isZh = lang.toLowerCase().startsWith("zh")
  const title = cfg.title ?? options?.name ?? (isZh ? "网络已断开" : "Offline")
  const message =
    cfg.message ??
    (isZh ? "当前网络不可用，恢复连接后可重新加载。" : "You are offline. Check your connection and try again.")
  const retryLabel = cfg.retryLabel ?? (isZh ? "重新加载" : "Retry")
  const htmlLang = escapeHtml(lang)
  const htmlTitle = escapeHtml(title)
  const htmlMessage = escapeHtml(message)
  const htmlRetry = escapeHtml(retryLabel)
  return [
    "<!doctype html>",
    `<html lang="${htmlLang}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">',
    `<title>${htmlTitle}</title>`,
    "<style>",
    ":root{color-scheme:light dark;--bg:#f8f9fb;--card:#ffffff;--fg:#1f232b;--muted:#5f6878;--bd:#e5e8ee;--btn:#343a46;--btn-fg:#ffffff}",
    "@media(prefers-color-scheme:dark){:root{--bg:#14161b;--card:#1a1d23;--fg:#d6d9df;--muted:#8b919e;--bd:#2c3039;--btn:#d6d9df;--btn-fg:#14161b}}",
    "*{box-sizing:border-box}html,body{height:100%;margin:0}body{display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}",
    ".card{width:100%;max-width:360px;padding:28px 24px;border:1px solid var(--bd);border-radius:14px;background:var(--card);text-align:center}",
    "h1{margin:0 0 8px;font-size:17px;font-weight:600}p{margin:0 0 20px;font-size:14px;line-height:1.55;color:var(--muted)}",
    ".btn{display:inline-flex;align-items:center;justify-content:center;height:36px;padding:0 18px;border-radius:8px;background:var(--btn);color:var(--btn-fg);font-size:14px;font-weight:500;text-decoration:none}",
    "</style>",
    "</head>",
    "<body>",
    '<main class="card">',
    `<h1>${htmlTitle}</h1>`,
    `<p>${htmlMessage}</p>`,
    `<a href="" class="btn">${htmlRetry}</a>`,
    "</main>",
    "</body>",
    "</html>",
  ].join("")
}

/**
 * 生成极简 Service Worker 源码：默认不注册 fetch 监听（避免缓存动态 CSP nonce 页面或干扰 version.json 更新）；
 * 启用 offlineFallback 时仅在页面导航请求（mode === "navigate"）失败时返回内联离线兜底页。
 *
 * @param {string} [scope]
 * @param {{ offlineFallback?: boolean | import("./pwa").PwaOfflineFallbackOptions; name?: string; lang?: string }} [options]
 * @returns {string}
 */
export function serviceWorkerSource(scope = "/", options) {
  const lines = [
    `const NAVIGATE_EVENT = ${JSON.stringify(PWA_NAVIGATE_EVENT)}`,
    `const SCOPE_PATH = ${JSON.stringify(scope)}`,
    "",
    "function inScope(pathname, scope) {",
    '  if (scope === "/") return true',
    '  const bare = scope.endsWith("/") ? scope.slice(0, -1) : scope',
    '  return pathname === bare || pathname.startsWith(bare + "/")',
    "}",
    "",
    'self.addEventListener("install", () => {',
    "  self.skipWaiting()",
    "})",
    "",
    'self.addEventListener("activate", (event) => {',
    "  event.waitUntil(self.clients.claim())",
    "})",
    "",
    'self.addEventListener("push", (event) => {',
    "  event.waitUntil(",
    "    (async () => {",
    "      if (!event.data) return",
    "      let payload",
    "      try {",
    "        payload = event.data.json()",
    "      } catch {",
    "        payload = { title: event.data.text() }",
    "      }",
    '      const title = typeof payload?.title === "string" && payload.title ? payload.title : ""',
    "      if (!title) return",
    "      const options = {}",
    '      if (typeof payload.body === "string" && payload.body) options.body = payload.body',
    '      if (typeof payload.tag === "string" && payload.tag) options.tag = payload.tag',
    '      if (typeof payload.icon === "string" && payload.icon) options.icon = payload.icon',
    "      if (payload.data !== undefined) options.data = payload.data",
    "      await self.registration.showNotification(title, options)",
    '      if (typeof payload.badge === "number" && Number.isFinite(payload.badge) && self.navigator?.setAppBadge) {',
    "        try {",
    "          if (payload.badge > 0) {",
    "            await self.navigator.setAppBadge(Math.floor(payload.badge))",
    "          } else if (self.navigator.clearAppBadge) {",
    "            await self.navigator.clearAppBadge()",
    "          }",
    "        } catch {}",
    "      }",
    "    })(),",
    "  )",
    "})",
    "",
    'self.addEventListener("notificationclick", (event) => {',
    "  event.notification.close()",
    "  const data = event.notification.data",
    "  const rawPath =",
    '    typeof data === "string"',
    "      ? data",
    '      : data && typeof data.path === "string"',
    "        ? data.path",
    '        : data && typeof data.url === "string"',
    "          ? data.url",
    "          : SCOPE_PATH",
    "  const scopeUrl = new URL(SCOPE_PATH, self.location.origin)",
    "  let targetUrl",
    "  try {",
    "    targetUrl = new URL(rawPath, scopeUrl)",
    "  } catch {",
    "    targetUrl = scopeUrl",
    "  }",
    "  if (targetUrl.origin !== self.location.origin) {",
    "    targetUrl = scopeUrl",
    "  }",
    "  const targetPath = targetUrl.pathname + targetUrl.search + targetUrl.hash",
    "  event.waitUntil(",
    '    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (clients) => {',
    "      if (inScope(targetUrl.pathname, SCOPE_PATH)) {",
    "        const scoped = clients.filter((client) => {",
    "          try {",
    "            const url = new URL(client.url)",
    "            return url.origin === self.location.origin && inScope(url.pathname, SCOPE_PATH)",
    "          } catch {",
    "            return false",
    "          }",
    "        })",
    "        const target =",
    "          scoped.find((c) => c.focused) ??",
    '          scoped.find((c) => c.visibilityState === "visible") ??',
    "          scoped[0]",
    "        if (target) {",
    "          target.postMessage({ type: NAVIGATE_EVENT, path: targetPath })",
    '          if ("focus" in target) await target.focus()',
    "          return",
    "        }",
    "      }",
    "      if (self.clients.openWindow) {",
    "        await self.clients.openWindow(targetUrl.href)",
    "      }",
    "    }),",
    "  )",
    "})",
    "",
  ]
  if (options?.offlineFallback) {
    lines.push(
      `const OFFLINE_HTML = ${JSON.stringify(buildOfflineHtml(options))}`,
      "",
      'self.addEventListener("fetch", (event) => {',
      '  if (event.request.mode !== "navigate") return',
      "  event.respondWith(",
      "    fetch(event.request).catch(",
      "      () =>",
      "        new Response(OFFLINE_HTML, {",
      "          status: 503,",
      '          headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },',
      "        }),",
      "    ),",
      "  )",
      "})",
      "",
    )
  }
  return lines.join("\n")
}

/**
 * 轻量 PWA Vite 插件：在开发服务器与客户端构建产物中提供 manifest.webmanifest 与极简 sw.js，
 * 并向 import.meta.env 注入 TENON_PWA_* 环境变量（SSR 与客户端同步可见，供根路由 <head> 渲染）。
 *
 * @param {import("./pwa").PwaOptions} options
 * @returns {import("vite").Plugin}
 */
export function pwaPlugin(options) {
  if (!options || typeof options.name !== "string" || options.name.trim() === "") {
    throw new Error("@tenon/start: pwa.name is required")
  }
  if (options.scope !== undefined && !options.scope.startsWith("/")) {
    throw new Error("@tenon/start: pwa.scope must start with /")
  }

  let manifestUrl = `/${MANIFEST_FILE}`
  let swUrl = `/${SW_FILE}`
  let manifestSource = ""
  let swSource = ""
  const swEnabled = options.serviceWorker !== false

  return {
    name: "tenon:pwa",
    config(config) {
      const base = config.base && config.base !== "./" ? config.base : "/"
      const prefix = base.endsWith("/") ? base : `${base}/`
      const scope = options.scope ?? prefix
      const startUrl = resolveBasePath(options.startUrl ?? prefix, prefix)
      const id = options.id ?? scope
      const display = options.display ?? "standalone"
      const normalizeIcon = (icon) => {
        const src = resolveBasePath(icon.src, prefix)
        const type = icon.type ?? inferIconType(src)
        return {
          src,
          ...(icon.sizes ? { sizes: icon.sizes } : {}),
          ...(type ? { type } : {}),
          ...(icon.purpose ? { purpose: icon.purpose } : {}),
        }
      }
      const icons = (options.icons ?? []).map(normalizeIcon)
      const shortcuts = (options.shortcuts ?? []).map((shortcut) => {
        const shortcutIcons = (shortcut.icons ?? []).map(normalizeIcon)
        return {
          name: shortcut.name,
          ...(shortcut.shortName ? { short_name: shortcut.shortName } : {}),
          ...(shortcut.description ? { description: shortcut.description } : {}),
          url: resolveBasePath(shortcut.url, prefix),
          ...(shortcutIcons.length > 0 ? { icons: shortcutIcons } : {}),
        }
      })
      const appleTouchIcon = pickAppleTouchIcon(options.appleTouchIcon, icons, prefix)

      manifestUrl = `${prefix}${MANIFEST_FILE}`
      swUrl = swEnabled ? `${prefix}${SW_FILE}` : ""
      manifestSource = `${JSON.stringify(
        {
          id,
          name: options.name,
          short_name: options.shortName ?? options.name,
          ...(options.description ? { description: options.description } : {}),
          ...(options.lang ? { lang: options.lang } : {}),
          start_url: startUrl,
          scope,
          display,
          ...(options.launchHandler ? { launch_handler: { client_mode: options.launchHandler.clientMode } } : {}),
          ...(options.themeColor ? { theme_color: options.themeColor } : {}),
          ...(options.backgroundColor ? { background_color: options.backgroundColor } : {}),
          ...(icons.length > 0 ? { icons } : {}),
          ...(shortcuts.length > 0 ? { shortcuts } : {}),
        },
        null,
        2,
      )}\n`
      swSource = swEnabled
        ? serviceWorkerSource(scope, {
            offlineFallback: options.offlineFallback,
            name: options.name,
            lang: options.lang,
          })
        : ""

      return {
        define: {
          "import.meta.env.TENON_PWA_MANIFEST_URL": JSON.stringify(manifestUrl),
          "import.meta.env.TENON_PWA_SW_URL": JSON.stringify(swUrl),
          "import.meta.env.TENON_PWA_SCOPE": JSON.stringify(scope),
          "import.meta.env.TENON_PWA_THEME_COLOR": JSON.stringify(options.themeColor ?? ""),
          "import.meta.env.TENON_PWA_THEME_COLOR_DARK": JSON.stringify(options.themeColorDark ?? ""),
          "import.meta.env.TENON_PWA_APPLE_ICON": JSON.stringify(appleTouchIcon),
        },
      }
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== "GET" && req.method !== "HEAD") {
          return next()
        }
        const pathname = (req.url ?? "").split("?")[0]
        if (pathname === manifestUrl || pathname === `/${MANIFEST_FILE}`) {
          res.statusCode = 200
          res.setHeader("Content-Type", "application/manifest+json; charset=utf-8")
          res.setHeader("Cache-Control", "no-cache")
          return req.method === "HEAD" ? res.end() : res.end(manifestSource)
        }
        if (swEnabled && (pathname === swUrl || pathname === `/${SW_FILE}`)) {
          res.statusCode = 200
          res.setHeader("Content-Type", "text/javascript; charset=utf-8")
          res.setHeader("Cache-Control", "no-cache")
          return req.method === "HEAD" ? res.end() : res.end(swSource)
        }
        next()
      })
    },
    generateBundle() {
      if (this.environment && this.environment.name !== "client") return
      this.emitFile({ type: "asset", fileName: MANIFEST_FILE, source: manifestSource })
      if (swEnabled) {
        this.emitFile({ type: "asset", fileName: SW_FILE, source: swSource })
      }
    },
  }
}
